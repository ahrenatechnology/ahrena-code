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

export class ArgosRoundStore extends Context.Service<
  ArgosRoundStore,
  {
    readonly load: (key: BudgetKey) => Effect.Effect<BudgetRecord, ArgosRoundStoreError>;
    /** One row per head: a second save of a head replaces the first. */
    readonly saveRound: (
      key: BudgetKey,
      round: ArgosRound,
    ) => Effect.Effect<void, ArgosRoundStoreError>;
    /** A person's act: no agent or MCP path may reach it. */
    readonly saveReset: (
      key: BudgetKey,
      reset: RoundReset,
    ) => Effect.Effect<void, ArgosRoundStoreError>;
  }
>()("ahrena-code/argosRounds/ArgosRoundStore") {}
