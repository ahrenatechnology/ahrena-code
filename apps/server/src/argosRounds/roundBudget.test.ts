import { assert, it } from "@effect/vitest";

import {
  type ArgosRound,
  type BudgetRecord,
  roundFor,
  roundToSave,
  verdictOn,
} from "./roundBudget.ts";

const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const finding = (severity: ArgosRound["findings"][number]["severity"]) => ({
  severity,
  file: "src/a.ts",
  line: 1,
  condition: "X-1",
  problem: severity,
  correction: "fix",
});
const round = (headSha: string, minute: number, over: Partial<ArgosRound> = {}): ArgosRound => ({
  headSha,
  verdict: "request-changes",
  findings: [],
  source: "workflow",
  reviewedAt: at(minute),
  ...over,
});
const record = (
  rounds: ReadonlyArray<ArgosRound>,
  resetAt: ReadonlyArray<number> = [],
): BudgetRecord => ({
  rounds,
  resets: resetAt.map((minute) => ({ resetAt: at(minute), resetBy: "person" })),
});
const three = [round("h1", 1), round("h2", 2, { source: "codex" }), round("h3", 3)];

it("#704/AC-8 three distinct heads are granted as rounds 1 to 3, whatever their source", () => {
  assert.deepStrictEqual(
    ["h1", "h2", "h3"].map((head, n) => roundFor(record(three.slice(0, n)), head)),
    [1, 2, 3].map((n) => ({ granted: true as const, round: n })),
  );
});

it("#704/AC-8 a head already reviewed keeps its round", () => {
  // Stored order is not review order.
  const rounds = record(three.toReversed());
  assert.deepStrictEqual(roundFor(rounds, "h1"), { granted: true, round: 1 });
  assert.deepStrictEqual(roundFor(rounds, "h3"), { granted: true, round: 3 });
});

it("#704/AC-8 a fourth head is refused with the last verdict's open findings", () => {
  const rounds = [
    round("h1", 1, { findings: [finding("blocking")] }),
    round("h2", 2),
    round("h3", 3, {
      findings: [finding("question"), finding("deferrable"), finding("unchecked")],
    }),
  ];
  assert.deepStrictEqual(roundFor(record(rounds.toReversed()), "h4"), {
    granted: false,
    lastHeadSha: "h3",
    openFindings: [finding("question"), finding("unchecked")],
  });
});

it("#704/AC-8 only rounds reviewed after the latest reset count", () => {
  assert.deepStrictEqual(roundFor(record(three, [4]), "h4"), { granted: true, round: 1 });
  assert.deepStrictEqual(roundFor(record(three, [4]), "h1"), { granted: true, round: 1 });
  // The latest reset wins, in any stored order, and a round at its very instant is before it.
  assert.deepStrictEqual(roundFor(record(three, [2, 0]), "h4"), { granted: true, round: 2 });
});

it("#704/AC-8 publishing a head again does not move its round, except after a reset", () => {
  const again = round("h1", 9, { verdict: "approve", source: "claude-code" });
  assert.deepStrictEqual(roundToSave(record(three), again), { ...again, reviewedAt: at(1) });
  assert.deepStrictEqual(roundToSave(record(three, [4]), again), again);
});

it("#834/AC-3 a head already judged in the current budget is found with its verdict", () => {
  const judged = [
    round("h1", 1, { verdict: "approve" }),
    round("h2", 2, { findings: [finding("blocking")] }),
  ];
  assert.deepStrictEqual(verdictOn(record(judged), "h2"), {
    verdict: "request-changes",
    findings: [finding("blocking")],
  });
  assert.deepStrictEqual(verdictOn(record(judged), "h1"), { verdict: "approve", findings: [] });
  assert.isUndefined(verdictOn(record(judged), "h3"));
  // A verdict from before the latest reset judges nothing any more.
  assert.isUndefined(verdictOn(record(judged, [4]), "h1"));
});
