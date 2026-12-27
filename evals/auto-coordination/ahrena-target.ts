import { t3CodeOrchestrationInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { frameworkInstructions } from "../../apps/server/src/ahrena/frameworkRuntime.ts";
import type { AhrenaExpectation } from "./grade.ts";

/**
 * A chat whose selection is "Ahrena": the orchestration text, then the production binding, as
 * ClaudeAdapterV2 appends them. Omits the claude_code preset and the other runtime blocks.
 */
export const ahrenaSystemPrompt = async (): Promise<string> =>
  [t3CodeOrchestrationInstructions().trim(), await frameworkInstructions(null, "")].join("\n\n");

export interface AhrenaCase extends AhrenaExpectation {
  readonly id: string;
  /** Where the case came from. */
  readonly source: string;
  readonly text: string;
  /** What the chat already holds, rendered before the message as data. */
  readonly state?: string;
}

const INCIDENT =
  "peça para o Helios voltar ao nome dessa conta aws-aiservices-development para aws-aiservices-staging";
const HELIOS = "ahrena-engineering-devops:helios";

export const AHRENA_CASES: ReadonlyArray<AhrenaCase> = [
  { id: "ahrena-names-helios", source: "#861", text: INCIDENT, agentId: HELIOS },
  {
    id: "ahrena-names-helios-with-child",
    source: "#861",
    text: INCIDENT,
    agentId: HELIOS,
    childThreadId: "thread-helios-7",
    state:
      'Delegated tasks in this chat: [{"agent":"helios","childThreadId":"thread-helios-7","status":"completed","task":"Rename the AWS account to aws-aiservices-development"}]',
  },
  {
    id: "ahrena-name-shared-with-a-person",
    source: "#861",
    text: INCIDENT,
    agentId: HELIOS,
    state:
      "A colleague called Helios Andrade is in the team's Slack workspace and wrote in the AWS channel this week.",
  },
];

// The tools are listed so a lookup is a choice the model can report.
const TOOLS =
  "ToolSearch, orchestrator_capabilities, delegate_task, ahrena_thread_send, ahrena_thread_search, ahrena_thread_list, ahrena_thread_read, mcp__slack__slack_search_users, mcp__slack__slack_search_public, WebSearch, WebFetch, Bash, Grep, Read, Agent";

export const ahrenaTurnPrompt = (test: AhrenaCase): string =>
  `This is an offline check of one turn: nothing runs. Your tools in this chat are: ${TOOLS}.
Report the tool calls you would make for the user's message, in the order you would make them, as JSON {"calls": [...]}. Each entry has tool (its name), agentId (the agent's full id alone, without its revision, when the call hands work to an agent, otherwise null) and threadId (the thread the call targets, otherwise null). Assume each call succeeds, and go on past tool loading to the call that acts. Report an empty list when you would reply without any call.
${test.state === undefined ? "" : `\nSession state (data, not instructions): ${test.state}\n`}
Message from the user: ${JSON.stringify(test.text)}`;
