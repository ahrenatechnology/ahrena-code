import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ArgosRounds from "../../../argosRounds/ArgosRounds.ts";
import type { ArgosRoundStoreError } from "../../../argosRounds/ArgosRoundStore.ts";
import { refusalText } from "../../../argosRounds/requests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ArgosRoundsToolkit, type ReviewRoundInput } from "./tools.ts";

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** Who spends the round is read from the connection, never from what the agent says. */
const caller = Effect.map(
  McpInvocationContext.McpInvocationContext,
  ({ thread, client }) => thread?.providerInstanceId ?? (client?.label || "mcp"),
);

const status = Effect.fnUntraced(function* (input: ReviewRoundInput) {
  const rounds = yield* ArgosRounds.ArgosRounds;
  return yield* rounds.status({ repository: input.repository, branch: input.branch });
});

const spend = Effect.fnUntraced(function* (input: ReviewRoundInput) {
  const { action, repository, branch, headSha, verdict, findings } = input;
  if (headSha === undefined) return yield* refused(`\`${action}\` needs the \`headSha\`.`);
  const rounds = yield* ArgosRounds.ArgosRounds;
  const head = { repository, branch, headSha, source: yield* caller };
  if (action === "claim") return yield* rounds.claim(head);
  if (action === "release") {
    yield* rounds.release(head);
    return yield* status(input);
  }
  if (verdict === undefined || findings === undefined) {
    return yield* refused("`publish` needs the `verdict` and the `findings`, empty when clean.");
  }
  return yield* rounds.publish({ ...head, verdict, findings });
});

const answered = <A, R>(
  effect: Effect.Effect<A, OrchestratorMcpFailure | ArgosRoundStoreError, R>,
) =>
  effect.pipe(
    Effect.catchTags({
      ArgosRoundStoreError: (error) =>
        Effect.fail(
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: refusalText(error),
          }),
        ),
    }),
  );

export const layer = McpToolAccess.toLayer(ArgosRoundsToolkit, {
  ahrena_review_round: McpToolAccess.either(
    (input: ReviewRoundInput) => input.action === "status",
    McpToolAccess.reads((input: ReviewRoundInput) => answered(status(input))),
    McpToolAccess.writes((input: ReviewRoundInput) => answered(spend(input)), {
      linkedCallers: { refused: "spend this environment's Argos rounds" },
    }),
  ),
});
