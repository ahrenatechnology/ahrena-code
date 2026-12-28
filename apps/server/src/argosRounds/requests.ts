import { ArgosRoundsRequestError, type ArgosRoundsResetInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ArgosRounds } from "./ArgosRounds.ts";
import type { ArgosRoundStoreError } from "./ArgosRoundStore.ts";

/** The budget already withholds the store's text: `cause` is only the correlation id to quote. */
export const refusalText = ({ message, cause }: ArgosRoundStoreError): string =>
  `${message} (${String(cause)})`;

/** `argosRounds.reset` for a client, the one path that reopens a spent budget. */
export const resetRequested = (
  rounds: ArgosRounds["Service"],
  input: ArgosRoundsResetInput,
  by: string,
): Effect.Effect<void, ArgosRoundsRequestError> =>
  rounds.reset({ repository: input.repository, branch: input.branch, by }).pipe(
    Effect.mapError(
      ({ cause }) =>
        new ArgosRoundsRequestError({
          message: `Failed to reset the Argos rounds. (${String(cause)})`,
        }),
    ),
  );
