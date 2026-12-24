import {
  AGENT_ACTION_PAGE_MAX,
  AgentAction,
  AgentActionError,
  AgentActionListResult,
  AgentActionTargetInput,
  IssueOperationError,
  IssueUnavailableError,
  McpCapabilityUnavailableError,
  OrchestratorMcpFailure,
  PositiveInt,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AgentActionLog from "../../../agentActions/AgentActionLog.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Orchestrator.OrchestratorV2,
  ProjectService.ProjectService,
  AgentActionLog.AgentActionLog,
];

const failure = Schema.Union([
  OrchestratorMcpFailure,
  McpCapabilityUnavailableError,
  AgentActionError,
  IssueOperationError,
  IssueUnavailableError,
]);

const ActionResult = Schema.Struct({ action: AgentAction });

const ListActionsTool = Tool.make("agent_actions_list", {
  description: "List what agents did or proposed on issues, newest first.",
  parameters: Schema.Struct({
    cursor: Schema.optional(PositiveInt.annotate({ description: "A page's nextCursor." })),
    limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(AGENT_ACTION_PAGE_MAX))),
  }),
  success: AgentActionListResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "List agent actions")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ApplyActionTool = Tool.make("agent_action_apply", {
  description: "Write a proposed, undone or failed agent action to its issue.",
  parameters: AgentActionTargetInput,
  success: ActionResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Apply agent action")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

const UndoActionTool = Tool.make("agent_action_undo", {
  description: "Reverse an applied agent action, keeping what people changed since.",
  parameters: AgentActionTargetInput,
  success: ActionResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Undo agent action")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const AgentActionsToolkit = Toolkit.make(ListActionsTool, ApplyActionTool, UndoActionTool);
