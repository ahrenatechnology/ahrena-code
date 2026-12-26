// The one Argos round budget per (repository, branch): every path that reviews claims a round
// here before it does, and publishes its verdict here after.
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  ArgosRoundStore,
  ArgosRoundStoreError,
  type BudgetDecision,
  type BudgetKey,
} from "./ArgosRoundStore.ts";
import { Finding } from "./finding.ts";
import {
  type ArgosRound,
  type BudgetRecord,
  MAX_ARGOS_ROUNDS,
  roundFor,
  type RoundGrant,
  roundToSave,
} from "./roundBudget.ts";

export const RoundGrantSchema = Schema.Union([
  Schema.Struct({ granted: Schema.Literal(true), round: Schema.Int }),
  Schema.Struct({
    granted: Schema.Literal(false),
    lastHeadSha: Schema.String,
    openFindings: Schema.Array(Finding),
  }),
]);

export interface HeadKey extends BudgetKey {
  readonly headSha: string;
}

export interface Claim extends HeadKey {
  /** Who asks: `workflow`, `claude-code`, `codex`... */
  readonly source: string;
}

export interface Verdict extends Claim {
  readonly verdict: ArgosRound["verdict"];
  readonly findings: ReadonlyArray<Finding>;
}

export interface BudgetStatus {
  readonly used: number;
  readonly max: number;
  /** The heads that spent a round, oldest first. */
  readonly heads: ReadonlyArray<string>;
  readonly lastVerdict?: ArgosRound | undefined;
}

export class ArgosRounds extends Context.Service<
  ArgosRounds,
  {
    /** Ask before reviewing a head. A granted head holds its round until published or released. */
    readonly claim: (claim: Claim) => Effect.Effect<RoundGrant, ArgosRoundStoreError>;
    /** Record a head's verdict. Refused, and not recorded, when the budget has no round for it. */
    readonly publish: (verdict: Verdict) => Effect.Effect<RoundGrant, ArgosRoundStoreError>;
    /** Give back the round of a claimed head whose review settled nothing. */
    readonly release: (head: HeadKey) => Effect.Effect<void, ArgosRoundStoreError>;
    /** A person's act: only the client-only RPC may call it, never MCP or a workflow. */
    readonly reset: (
      input: BudgetKey & { readonly by: string },
    ) => Effect.Effect<void, ArgosRoundStoreError>;
    readonly status: (key: BudgetKey) => Effect.Effect<BudgetStatus, ArgosRoundStoreError>;
  }
>()("ahrena-code/argosRounds/ArgosRounds") {}

const unwired = Effect.fn("ArgosRounds.unavailable")(function* () {
  return yield* new ArgosRoundStoreError({
    operation: "open",
    cause: "No Argos round store is wired.",
  });
});

/** Where no budget is wired nothing is reviewed: every operation fails. */
export const unavailable = ArgosRounds.of({
  claim: unwired,
  publish: unwired,
  release: unwired,
  reset: unwired,
  status: unwired,
});

/** One spelling per repository, so no path gets a second budget by writing it differently. */
const normalized = ({ repository, branch }: BudgetKey): BudgetKey => ({
  repository: repository.toLowerCase().replace(/\.git$/, ""),
  branch,
});

/** The rounds published since the latest reset, oldest first. */
const published = ({ rounds, resets }: BudgetRecord): ReadonlyArray<ArgosRound> => {
  const since = Math.max(-Infinity, ...resets.map((reset) => Date.parse(reset.resetAt)));
  return rounds
    .filter((round) => Date.parse(round.reviewedAt) > since)
    .toSorted((left, right) => Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt));
};

interface Held {
  readonly headSha: string;
  readonly source: string;
  readonly reviewedAt: string;
}

/**
 * The record a claim is judged against: the published rounds, and one for each head still being
 * reviewed, which leaves the last published findings open.
 */
const withHeld = (record: BudgetRecord, held: ReadonlyArray<Held>): BudgetRecord => {
  const rounds = published(record);
  const findings = rounds.at(-1)?.findings ?? [];
  const pending = held
    .filter((claim) => !rounds.some((round) => round.headSha === claim.headSha))
    .map((claim): ArgosRound => ({ ...claim, verdict: "comment", findings }));
  return { rounds: [...rounds, ...pending], resets: [] };
};

/** The store's own error stays in the log: a caller gets the operation and an id to find it by. */
const withhold = Effect.fn("ArgosRounds.withhold")(function* ({
  cause,
  operation,
}: ArgosRoundStoreError) {
  const drawn = yield* Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER);
  const correlationId = drawn.toString(36);
  const code =
    typeof cause === "object" && cause !== null && "_tag" in cause ? String(cause._tag) : "unknown";
  yield* Effect.logError("Argos round store failed", { operation, code, correlationId });
  return yield* new ArgosRoundStoreError({ operation, cause: `correlation id ${correlationId}` });
});

const withheld = <A>(effect: Effect.Effect<A, ArgosRoundStoreError>) =>
  effect.pipe(Effect.catchTags({ ArgosRoundStoreError: withhold }));

const make = Effect.gen(function* () {
  const port = yield* ArgosRoundStore;
  const store: Omit<ArgosRoundStore["Service"], "saveRound"> = {
    load: (key) => withheld(port.load(key)),
    transact: (key, decide) => withheld(port.transact(key, decide)),
    saveReset: (key, reset) => withheld(port.saveReset(key, reset)),
  };
  // Held claims live in this process. What is saved is judged and written in one store
  // transaction, which holds across processes.
  const locks = new Map<string, Semaphore.Semaphore>();
  const held = new Map<string, Map<string, Held>>();
  const idOf = ({ repository, branch }: BudgetKey) => `${repository}\n${branch}`;

  const alone = <A, E>(key: BudgetKey, effect: Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      const lock = locks.get(idOf(key)) ?? Semaphore.makeUnsafe(1);
      locks.set(idOf(key), lock);
      return lock.withPermit(effect);
    });
  const heldOn = (key: BudgetKey) => {
    const claims = held.get(idOf(key)) ?? new Map<string, Held>();
    held.set(idOf(key), claims);
    return claims;
  };
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const claim = Effect.fn("ArgosRounds.claim")(function* (input: Claim) {
    const key = normalized(input);
    const { headSha, source } = input;
    return yield* alone(
      key,
      Effect.gen(function* () {
        const claims = heldOn(key);
        const grant = yield* store.transact(key, (record) => ({
          result: roundFor(withHeld(record, [...claims.values()]), headSha),
        }));
        if (grant.granted && !claims.has(headSha)) {
          claims.set(headSha, { headSha, source, reviewedAt: yield* now });
        }
        return grant;
      }),
    );
  });

  const publish = Effect.fn("ArgosRounds.publish")(function* (input: Verdict) {
    const key = normalized(input);
    const { headSha, source, verdict, findings } = input;
    return yield* alone(
      key,
      Effect.gen(function* () {
        const claims = heldOn(key);
        const reviewedAt = claims.get(headSha)?.reviewedAt ?? (yield* now);
        const round = { headSha, source, verdict, findings, reviewedAt };
        const grant = yield* store.transact(key, (record): BudgetDecision<RoundGrant> => {
          // Another process may have filled the budget since this head was claimed here, so
          // the saved rounds are judged on their own before the held claims are added.
          const saved = roundFor(record, headSha);
          if (!saved.granted) return { result: saved };
          const open = roundFor(withHeld(record, [...claims.values()]), headSha);
          return open.granted
            ? { result: open, save: roundToSave(record, round) }
            : { result: open };
        });
        if (!grant.granted) return grant;
        claims.delete(headSha);
        return grant;
      }),
    );
  });

  const release = Effect.fn("ArgosRounds.release")(function* (input: HeadKey) {
    const key = normalized(input);
    yield* alone(
      key,
      Effect.sync(() => void heldOn(key).delete(input.headSha)),
    );
  });

  const reset = Effect.fn("ArgosRounds.reset")(function* (
    input: BudgetKey & { readonly by: string },
  ) {
    const key = normalized(input);
    yield* alone(
      key,
      Effect.gen(function* () {
        yield* store.saveReset(key, { resetAt: yield* now, resetBy: input.by });
        heldOn(key).clear();
      }),
    );
  });

  const status = Effect.fn("ArgosRounds.status")(function* (input: BudgetKey) {
    const rounds = published(yield* store.load(normalized(input)));
    return {
      used: rounds.length,
      max: MAX_ARGOS_ROUNDS,
      heads: rounds.map((round) => round.headSha),
      lastVerdict: rounds.at(-1),
    } satisfies BudgetStatus;
  });

  return ArgosRounds.of({ claim, publish, release, reset, status });
});

export const layer = Layer.effect(ArgosRounds, make);

/** The budget as agents and workflow steps hold it: everything but a person's reset. */
export const withoutReset = (rounds: ArgosRounds["Service"]): ArgosRounds["Service"] =>
  ArgosRounds.of({
    ...rounds,
    reset: Effect.fn("ArgosRounds.refuseReset")(function* () {
      return yield* new ArgosRoundStoreError({
        operation: "reset",
        cause: "Only a person resets the Argos rounds.",
      });
    }),
  });
