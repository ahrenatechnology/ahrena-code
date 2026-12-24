import type { AgentActionId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as AgentActionLog from "../../../agentActions/AgentActionLog.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { AgentActionsToolkit } from "./tools.ts";

const make = Effect.gen(function* () {
  const log = yield* AgentActionLog.AgentActionLog;
  const capability = McpInvocationContext.requireMcpCapability("issues");

  const change = (run: AgentActionLog.AgentActionLog["Service"]["apply"]) =>
    McpToolAccess.writesWithCapability((input: { readonly id: AgentActionId }) =>
      capability.pipe(
        Effect.andThen(run(input.id)),
        Effect.map((action) => ({ action })),
      ),
    );

  return {
    agent_actions_list: McpToolAccess.reads((input) =>
      // Rows carry whole comments, so an agent gets a short page unless it asks for more.
      capability.pipe(Effect.andThen(log.list({ ...input, limit: input.limit ?? 10 }))),
    ),
    agent_action_apply: change(log.apply),
    agent_action_undo: change(log.undo),
  } satisfies McpToolAccess.Handlers<typeof AgentActionsToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(AgentActionsToolkit, make);
