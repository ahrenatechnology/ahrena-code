import { OrchestratorMcpFailure, resolveAutoDisplayName } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { checkChildTitle } from "../orchestration-v2/childSessionTitle.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as ServerSettings from "../serverSettings.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

/** Enough to pass the person's latest request even when agent wake-ups were queued after it. */
const RECENT_USER_MESSAGES = 8;

const refusal = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unreadable = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

/**
 * The one gate every path that names a child session goes through: the caller's title must be
 * present, name the work rather than a role, and not copy the message that triggered the call.
 * It runs before anything is created, and its refusal tells the agent how to retry.
 */
export const requireChildTitle = Effect.fn("mcp.requireChildTitle")(function* (
  services: {
    readonly threads: ThreadManagementService.ThreadManagementService["Service"];
    readonly settings: ServerSettings.ServerSettingsService["Service"];
  },
  scope: Pick<McpInvocationScope, "thread">,
  title: string | undefined,
) {
  const autoDisplayName = resolveAutoDisplayName(
    yield* services.settings.getSettings.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("child title check could not read server settings", { cause }),
      ),
      Effect.mapError(() => unreadable("Unable to read server settings to check `title`.")),
    ),
  );
  const named = checkChildTitle({ title, autoDisplayName });
  if (!named.ok) return yield* refusal(named.message);
  if (scope.thread === undefined) return named.title;
  const { threadId } = scope.thread;
  const { messages } = yield* services.threads
    .getThreadRecords(threadId, ["messages"], {
      messageRoles: ["user"],
      recentMessageLimit: RECENT_USER_MESSAGES,
    })
    .pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("child title check could not read the thread", {
          threadId,
          cause,
        }),
      ),
      Effect.mapError(() => unreadable("Unable to read this thread to check `title`.")),
    );
  const triggering = messages.findLast(
    (message) =>
      message.role === "user" &&
      message.notification === undefined &&
      message.delegatedCompletion === undefined,
  );
  const checked = checkChildTitle({ title, userMessage: triggering?.text, autoDisplayName });
  if (!checked.ok) return yield* refusal(checked.message);
  return checked.title;
});
