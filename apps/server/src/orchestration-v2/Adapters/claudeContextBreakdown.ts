import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import {
  ContextBreakdownCategoryId,
  ContextBreakdownKind,
  type ContextBreakdown,
  type ContextBreakdownCategory,
  type ContextBreakdownItem,
  type ContextItemCategoryId,
  type ContextWindowDetailResult,
} from "@t3tools/contracts";
import {
  capContextItems,
  capContextLeaves,
  contextItemLabel,
  contextTokens,
} from "@t3tools/shared/contextBreakdownItems";
import * as Schema from "effect/Schema";

export type ClaudeContextUsage = Pick<
  SDKControlGetContextUsageResponse,
  | "categories"
  | "maxTokens"
  | "memoryFiles"
  | "mcpTools"
  | "agents"
  | "skills"
  | "autoCompactThreshold"
  | "isAutoCompactEnabled"
>;

const CLAUDE_ROW_IDS = new Set<ContextBreakdownCategoryId>([
  "system_prompt",
  "system_tools",
  "mcp_tools",
  "mcp_instructions",
  "mcp_tools_deferred",
  "system_tools_deferred",
  "custom_agents",
  "memory_files",
  "skills",
  "messages",
  "autocompact_buffer",
  "compact_buffer",
  "free_space",
]);

const isCategoryId = Schema.is(ContextBreakdownCategoryId);
const isKind = Schema.is(ContextBreakdownKind);

function percentOfWindow(tokens: number, maxTokens: number): number | undefined {
  return Number.isFinite(maxTokens) && maxTokens > 0
    ? Math.round((tokens / maxTokens) * 1000) / 10
    : undefined;
}

function loadedMcpTools(usage: ClaudeContextUsage) {
  return (usage.mcpTools ?? []).filter((tool) => tool.isLoaded !== false);
}

function itemCountOf(usage: ClaudeContextUsage, id: ContextBreakdownCategoryId): number {
  switch (id) {
    case "memory_files":
      return usage.memoryFiles?.length ?? 0;
    case "mcp_tools":
      return loadedMcpTools(usage).length;
    case "custom_agents":
      return usage.agents?.length ?? 0;
    case "skills":
      return usage.skills?.skillFrontmatter?.length ?? 0;
    default:
      return 0;
  }
}

function categoryOf(
  usage: ClaudeContextUsage,
  row: ClaudeContextUsage["categories"][number],
): ContextBreakdownCategory | undefined {
  const id: unknown = row.id;
  const tokens = contextTokens(row.tokens);
  if (!isCategoryId(id) || !CLAUDE_ROW_IDS.has(id) || !isKind(row.kind) || tokens === undefined) {
    return undefined;
  }
  const percent = percentOfWindow(tokens, usage.maxTokens);
  return {
    id,
    kind: row.kind,
    tokens,
    ...(percent === undefined ? {} : { percent }),
    ...(itemCountOf(usage, id) > 0 ? { hasItems: true } : {}),
  };
}

/** Rows come from the stable `id` and `kind`; a row without a known id is not a row. */
export function claudeContextBreakdown(usage: ClaudeContextUsage): {
  readonly breakdown: ContextBreakdown;
  readonly autoCompactThreshold?: number;
} {
  const categories = usage.categories
    .map((row) => categoryOf(usage, row))
    .filter((category) => category !== undefined)
    .slice(0, 32);
  const threshold = contextTokens(usage.autoCompactThreshold);
  return {
    breakdown: { coverage: "full", categories },
    ...(usage.isAutoCompactEnabled && threshold !== undefined && threshold > 0
      ? { autoCompactThreshold: threshold }
      : {}),
  };
}

function leafItems(
  entries: ReadonlyArray<{ label: unknown; tokens: unknown }>,
): ReadonlyArray<ContextBreakdownItem> {
  const { leaves } = capContextLeaves(entries);
  return leaves;
}

// A memory file is named by its file name and scope; its path is the CLI machine's, not ours.
function memoryFileItems(usage: ClaudeContextUsage): ReadonlyArray<ContextBreakdownItem> {
  return leafItems(
    usage.memoryFiles.map((file) => {
      const name = contextItemLabel(file.path);
      const scope = contextItemLabel(file.type);
      return {
        label: name === undefined || scope === undefined ? name : `${name} (${scope})`,
        tokens: file.tokens,
      };
    }),
  );
}

function mcpServerItems(usage: ClaudeContextUsage): ReadonlyArray<ContextBreakdownItem> {
  const byServer = Map.groupBy(loadedMcpTools(usage), (tool) => tool.serverName);
  const items: ContextBreakdownItem[] = [];
  for (const [serverName, tools] of byServer) {
    const label = contextItemLabel(serverName);
    if (label === undefined) continue;
    const prefix = `mcp__${serverName}__`;
    const { leaves, omittedCount, omittedTokens } = capContextLeaves(
      tools.map((tool) => ({
        label: tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name,
        tokens: tool.tokens,
      })),
    );
    items.push({
      label,
      tokens: tools.reduce((sum, tool) => sum + (contextTokens(tool.tokens) ?? 0), 0),
      children: leaves,
      ...(omittedCount > 0 ? { omittedCount, omittedTokens } : {}),
    });
  }
  return items;
}

export function claudeContextDetail(
  usage: ClaudeContextUsage,
  category: ContextItemCategoryId,
): ContextWindowDetailResult | undefined {
  switch (category) {
    case "memory_files":
      return { category, items: capContextItems(memoryFileItems(usage)) };
    case "mcp_tools":
      return { category, items: capContextItems(mcpServerItems(usage)) };
    case "custom_agents":
      return {
        category,
        items: capContextItems(
          leafItems(
            usage.agents.map((agent) => ({ label: agent.agentType, tokens: agent.tokens })),
          ),
        ),
      };
    case "skills":
      return {
        category,
        items: capContextItems(
          leafItems(
            (usage.skills?.skillFrontmatter ?? []).map((skill) => ({
              label: skill.name,
              tokens: skill.tokens,
            })),
          ),
        ),
      };
    default:
      return undefined;
  }
}
