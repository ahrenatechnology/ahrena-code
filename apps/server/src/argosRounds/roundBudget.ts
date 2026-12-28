// One Argos round budget per (repository, branch), whichever path asked for the review.
import * as Schema from "effect/Schema";

import { Finding } from "./finding.ts";

/** A round is one head reviewed, however many verdicts were published for it. */
export const MAX_ARGOS_ROUNDS = 3;

export const ArgosRound = Schema.Struct({
  headSha: Schema.String,
  verdict: Schema.Literals(["approve", "comment", "request-changes"]),
  findings: Schema.Array(Finding),
  /** Who asked: `workflow`, `claude-code`, `codex`... It does not change the count. */
  source: Schema.NonEmptyString,
  /** ISO 8601, when the head was first reviewed in the current budget. */
  reviewedAt: Schema.String,
});
export type ArgosRound = typeof ArgosRound.Type;

/** A verdict the budget already holds for a head. */
export const Judged = Schema.Struct({
  verdict: ArgosRound.fields.verdict,
  findings: ArgosRound.fields.findings,
});
export type Judged = typeof Judged.Type;

/** A person clearing the budget. */
export interface RoundReset {
  readonly resetAt: string;
  readonly resetBy: string;
}

export interface BudgetRecord {
  readonly rounds: ReadonlyArray<ArgosRound>;
  readonly resets: ReadonlyArray<RoundReset>;
}

export type RoundGrant =
  | {
      readonly granted: true;
      readonly round: number;
      /** Set when the head already has a verdict: reuse it, and the round counts nothing new. */
      readonly reviewed?: Judged | undefined;
    }
  | {
      readonly granted: false;
      readonly lastHeadSha: string;
      readonly openFindings: ReadonlyArray<Finding>;
    };

/** The rounds reviewed after the latest reset, oldest first. */
const counted = ({ rounds, resets }: BudgetRecord): ReadonlyArray<ArgosRound> => {
  const since = Math.max(-Infinity, ...resets.map((reset) => Date.parse(reset.resetAt)));
  return rounds
    .filter((round) => Date.parse(round.reviewedAt) > since)
    .toSorted((left, right) => Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt));
};

/** The round a review of `headSha` would be, or the refusal a person is escalated with. */
export const roundFor = (record: BudgetRecord, headSha: string): RoundGrant => {
  const rounds = counted(record);
  const at = rounds.findIndex((round) => round.headSha === headSha);
  if (at !== -1) return { granted: true, round: at + 1 };
  const last = rounds.at(-1);
  if (last === undefined || rounds.length < MAX_ARGOS_ROUNDS) {
    return { granted: true, round: rounds.length + 1 };
  }
  return {
    granted: false,
    lastHeadSha: last.headSha,
    openFindings: last.findings.filter((finding) => finding.severity !== "deferrable"),
  };
};

/** The row to store for a published verdict: a head that already counts keeps its date. */
export const roundToSave = (record: BudgetRecord, round: ArgosRound): ArgosRound => {
  const first = counted(record).find((known) => known.headSha === round.headSha);
  return first === undefined ? round : { ...round, reviewedAt: first.reviewedAt };
};

/** The verdict published for `headSha` in the current budget, if it has one. */
export const verdictOn = (record: BudgetRecord, headSha: string): Judged | undefined => {
  const judged = counted(record).find((round) => round.headSha === headSha);
  return judged === undefined ? undefined : { verdict: judged.verdict, findings: judged.findings };
};
