// The in-memory stand-in for the store port, for the tests of what consumes the budget.
import * as Effect from "effect/Effect";

import { ArgosRoundStore, type BudgetKey } from "./ArgosRoundStore.ts";
import type { BudgetRecord } from "./roundBudget.ts";

export const inMemoryRoundStore = () => {
  const records = new Map<string, BudgetRecord>();
  const at = (key: BudgetKey) => `${key.repository}\n${key.branch}`;
  const read = (key: BudgetKey): BudgetRecord => records.get(at(key)) ?? { rounds: [], resets: [] };
  return ArgosRoundStore.of({
    // Yields, as a real read does, so concurrent callers interleave.
    load: (key) =>
      Effect.andThen(
        Effect.yieldNow,
        Effect.sync(() => read(key)),
      ),
    saveRound: (key, round) =>
      Effect.sync(() => {
        const { rounds, resets } = read(key);
        records.set(at(key), {
          rounds: [...rounds.filter((known) => known.headSha !== round.headSha), round],
          resets,
        });
      }),
    saveReset: (key, reset) =>
      Effect.sync(() => {
        const { rounds, resets } = read(key);
        records.set(at(key), { rounds, resets: [...resets, reset] });
      }),
  });
};
