import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import type {
  AcpAdapterFlavor,
  AcpAdapterSubagentUpdate,
} from "@t3tools/provider-acp/server/adapter";

const decodeAgentInput = Schema.decodeUnknownOption(
  Schema.Struct({
    prompt: Schema.String,
    description: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
    run_in_background: Schema.optionalKey(Schema.Boolean),
  }),
);
const decodeAsyncResponse = Schema.decodeUnknownOption(
  Schema.Struct({
    claudeCode: Schema.Struct({ toolResponse: Schema.Struct({ isAsync: Schema.Boolean }) }),
  }),
);

const isSpawnTool = (name: unknown) => name === "Agent" || name === "Task";

/**
 * Claude Code starts `Agent` without asking, in every permission mode. An ask rule makes it ask,
 * so the adapter can refuse a spawn before it runs.
 */
export const CLAUDE_ACP_SESSION_META = {
  claudeCode: { options: { settings: { permissions: { ask: ["Agent", "Task"] } } } },
};

const decodeSpawnInput = Schema.decodeUnknownOption(
  Schema.Struct({
    subagent_type: Schema.optionalKey(Schema.String),
    prompt: Schema.optionalKey(Schema.String),
  }),
);
const decodeSubagentCall = Schema.decodeUnknownOption(
  Schema.Struct({ claudeCode: Schema.Struct({ parentToolUseId: Schema.String }) }),
);

export const claudeNativeSpawnRequest: NonNullable<AcpAdapterFlavor["nativeSpawnRequest"]> = (
  request,
  trackedTool,
) => {
  const { toolCall } = request;
  if (!isSpawnTool(toolCall.name ?? trackedTool(toolCall.toolCallId)?.data.name)) return;
  const input = Option.getOrUndefined(decodeSpawnInput(toolCall.rawInput));
  const parent = Option.getOrUndefined(decodeSubagentCall(toolCall._meta))?.claudeCode
    .parentToolUseId;
  const parentInput =
    parent === undefined
      ? undefined
      : Option.getOrUndefined(decodeSpawnInput(trackedTool(parent)?.data.rawInput));
  return {
    agentType: input?.subagent_type,
    task: input?.prompt ?? "",
    // Set, even empty, for a subagent's own spawn: it inherits no order and no round.
    ...(parent === undefined ? {} : { callerAgentType: parentInput?.subagent_type ?? "" }),
  };
};

export function isClaudeProvisionalSubagentTool(tool: AcpToolCallState): boolean {
  return (
    isSpawnTool(tool.data.name) &&
    tool.status !== "failed" &&
    tool.status !== "completed" &&
    Option.isNone(decodeAgentInput(tool.data.rawInput))
  );
}

export function extractClaudeSubagentUpdate(
  tool: AcpToolCallState,
): AcpAdapterSubagentUpdate | undefined {
  if (!isSpawnTool(tool.data.name)) return;
  const input = decodeAgentInput(tool.data.rawInput);
  if (Option.isNone(input)) return;
  const response = decodeAsyncResponse(tool.data.meta);
  const background =
    input.value.run_in_background === true ||
    (Option.isSome(response) && response.value.claudeCode.toolResponse.isAsync);
  return {
    nativeTaskId: tool.toolCallId,
    childSessionId: null,
    prompt: input.value.prompt,
    title: input.value.description ?? null,
    model: input.value.model ?? null,
    status:
      tool.status === "failed"
        ? "failed"
        : tool.status === "completed" && !background
          ? "completed"
          : "running",
    result: null,
  };
}
