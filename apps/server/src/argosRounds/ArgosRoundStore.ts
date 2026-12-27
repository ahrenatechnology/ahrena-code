import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ArgosRound, BudgetRecord, RoundReset } from "./roundBudget.ts";

export class ArgosRoundStoreError extends Schema.TaggedError<ArgosRoundStoreError>()(
  "ArgosRoundStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Failed to ${this.operation} the Argos rounds.`;
  }
}

export interface BudgetKey {
  readonly repository: string;
  readonly branch: string;
}

/** What a decision on a budget yields, and the round it has the store save, if any. */
export interface BudgetDecision<A> {
  readonly result: A;
  readonly save?: ArgosRound | undefined;
}

export class ArgosRoundStore extends Context.Service<
  ArgosRoundStore,
  {
    readonly load: (key: BudgetKey) => Effect.Effect<BudgetRecord, ArgosRoundStoreError>;
    /**
     * One row per head: a second save replaces the first, keeping the date the head first had
     * since the latest reset.
     */
    readonly saveRound: (
      key: BudgetKey,
      round: ArgosRound,
    ) => Effect.Effect<void, ArgosRoundStoreError>;
    /**
     * Read, decide and save as one write transaction, so no other writer of the budget, in this
     * process or another, comes between what `decide` saw and what it saves. `decide` is pure.
     */
    readonly transact: <A>(
      key: BudgetKey,
      decide: (record: BudgetRecord) => BudgetDecision<A>,
    ) => Effect.Effect<A, ArgosRoundStoreError>;
    /** A person's act: no agent or MCP path may reach it. */
    readonly saveReset: (
      key: BudgetKey,
      reset: RoundReset,
    ) => Effect.Effect<void, ArgosRoundStoreError>;
  }
>()("ahrena-code/argosRounds/ArgosRoundStore") {}
