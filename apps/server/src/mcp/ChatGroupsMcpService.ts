import {
  OrchestratorMcpFailure,
  ThreadId,
  type ChatGroupMcpMutation,
  type ChatGroupListResult,
} from "@t3tools/contracts";
import { chatGroupsFromState } from "@t3tools/shared/chatGroups";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

type Mutation = typeof ChatGroupMcpMutation.Type;
export class ChatGroupsMcpService extends Context.Service<
  ChatGroupsMcpService,
  {
    readonly list: (
      scope: McpInvocationContext.McpInvocationScope,
    ) => Effect.Effect<typeof ChatGroupListResult.Type, OrchestratorMcpFailure>;
    readonly update: (
      scope: McpInvocationContext.McpInvocationScope,
      mutation: Mutation,
    ) => Effect.Effect<typeof ChatGroupListResult.Type, OrchestratorMcpFailure>;
  }
>()("ahrena-code/mcp/ChatGroupsMcpService") {}
const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const authorize = Effect.fn("ChatGroupsMcpService.authorize")(function* (
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    yield* McpInvocationContext.requireThreadScope(scope, "ahrena_groups_list");
    if (!scope.capabilities.has("orchestration"))
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "This session does not grant chat organization capabilities.",
      });
  });
  const list = Effect.fn("ChatGroupsMcpService.list")(function* (
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    yield* authorize(scope);
    const state = (yield* settings.getSettings.pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; clients show only this detail
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not read chat groups.",
          }),
      ),
    )).chatGroupSync;
    const prefix = `${scope.environmentId}:`;
    return {
      groups: chatGroupsFromState(state).map((group) => ({
        id: group.id,
        name: group.name,
        threadIds: group.threadKeys
          .filter((key) => key.startsWith(prefix))
          .map((key) => ThreadId.make(key.slice(prefix.length))),
      })),
    };
  });
  const update = Effect.fn("ChatGroupsMcpService.update")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    mutation: Mutation,
  ) {
    yield* authorize(scope);
    if (mutation.action === "move") {
      for (const threadId of mutation.threadIds) {
        const thread = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (!thread || thread.deletedAt !== null)
          return yield* new OrchestratorMcpFailure({
            code: "thread_not_found",
            message: "A chat does not exist in this environment.",
          });
      }
    }
    yield* settings
      .updateChatGroups(
        mutation.action === "move"
          ? {
              action: "move",
              groupId: mutation.groupId,
              threadKeys: mutation.threadIds.map((id) => `${scope.environmentId}:${id}`),
            }
          : mutation,
      )
      .pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; clients show only this detail
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "Could not update the group. List groups and verify the group id before retrying.",
            }),
        ),
      );
    return yield* list(scope);
  });
  return ChatGroupsMcpService.of({ list, update });
});
export const layer = Layer.effect(ChatGroupsMcpService, make);
