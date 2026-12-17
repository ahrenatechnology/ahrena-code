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

const MAX_CONTEXT_ITEMS = 500;
const MAX_CONTEXT_LABEL = 512;

/** A label never carries a path: the last segment of either separator style is all that is kept. */
function contextItemLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const last = raw
    .trim()
    .split(/[\\/]/u)
    .findLast((segment) => segment.trim().length > 0)
    ?.trim();
  return last === undefined || last.length === 0
    ? undefined
    : last.slice(0, MAX_CONTEXT_LABEL).trim();
}

function contextTokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

/** Keeps the largest entries up to the contract's limit; the rest are counted, not listed. */
function capContextLeaves(entries: ReadonlyArray<{ label: unknown; tokens: unknown }>): {
  readonly leaves: NonNullable<ContextBreakdownItem["children"]>;
  readonly omittedCount: number;
  readonly omittedTokens: number;
} {
  const valid: Array<{ label: string; tokens: number }> = [];
  let omittedCount = 0;
  let omittedTokens = 0;
  for (const entry of entries) {
    const label = contextItemLabel(entry.label);
    const tokens = contextTokens(entry.tokens);
    if (label !== undefined && tokens !== undefined) {
      valid.push({ label, tokens });
    } else {
      omittedCount += 1;
      omittedTokens += tokens ?? 0;
    }
  }
  valid.sort((left, right) => right.tokens - left.tokens);
  for (const entry of valid.slice(MAX_CONTEXT_ITEMS)) {
    omittedCount += 1;
    omittedTokens += entry.tokens;
  }
  return { leaves: valid.slice(0, MAX_CONTEXT_ITEMS), omittedCount, omittedTokens };
}

const isCategoryId = Schema.is(ContextBreakdownCategoryId);
const isKind = Schema.is(ContextBreakdownKind);

function percentOfWindow(tokens: number, maxTokens: number): number | undefined {
  return Number.isFinite(maxTokens) && maxTokens > 0
    ? Math.round((tokens / maxTokens) * 1000) / 10
    : undefined;
}

function loadedMcpTools(usage: ClaudeContextUsage) {
  return usage.mcpTools.filter((tool) => tool.isLoaded !== false);
}

function itemCountOf(usage: ClaudeContextUsage, id: ContextBreakdownCategoryId): number {
  switch (id) {
    case "memory_files":
      return usage.memoryFiles.length;
    case "mcp_tools":
      return loadedMcpTools(usage).length;
    case "custom_agents":
      return usage.agents.length;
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

/**
 * Rows come from the stable `id` and `kind`; a row without a known id is not a row.
 * A dropped row makes the coverage `partial`; with no row left there is no breakdown.
 */
export function claudeContextBreakdown(usage: ClaudeContextUsage): {
  readonly breakdown: ContextBreakdown | undefined;
  readonly autoCompactThreshold?: number;
} {
  const categories = usage.categories
    .map((row) => categoryOf(usage, row))
    .filter((category) => category !== undefined)
    .slice(0, 32);
  const threshold = contextTokens(usage.autoCompactThreshold);
  return {
    breakdown:
      categories.length === 0
        ? undefined
        : {
            coverage: categories.length === usage.categories.length ? "full" : "partial",
            categories,
          },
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
  return items.sort((left, right) => right.tokens - left.tokens).slice(0, MAX_CONTEXT_ITEMS);
}

/** The categories whose items Claude's usage read lists; any other has no detail to answer. */
const CLAUDE_DETAIL_CATEGORIES = [
  "memory_files",
  "mcp_tools",
  "custom_agents",
  "skills",
] as const satisfies ReadonlyArray<ContextItemCategoryId>;

type ClaudeDetailCategory = (typeof CLAUDE_DETAIL_CATEGORIES)[number];

export function isClaudeDetailCategory(
  category: ContextItemCategoryId,
): category is ClaudeDetailCategory {
  return CLAUDE_DETAIL_CATEGORIES.some((supported) => supported === category);
}

export function claudeContextDetail(
  usage: ClaudeContextUsage,
  category: ClaudeDetailCategory,
): ContextWindowDetailResult {
  switch (category) {
    case "memory_files":
      return { category, items: memoryFileItems(usage) };
    case "mcp_tools":
      return { category, items: mcpServerItems(usage) };
    case "custom_agents":
      return {
        category,
        items: leafItems(
          usage.agents.map((agent) => ({ label: agent.agentType, tokens: agent.tokens })),
        ),
      };
    case "skills":
      return {
        category,
        items: leafItems(
          (usage.skills?.skillFrontmatter ?? []).map((skill) => ({
            label: skill.name,
            tokens: skill.tokens,
          })),
        ),
      };
  }
}

/** Every category Claude's full read lists, for a caller that keeps them past the session. */
export function claudeContextDetails(
  usage: ClaudeContextUsage,
): ReadonlyArray<ContextWindowDetailResult> {
  return CLAUDE_DETAIL_CATEGORIES.map((category) => claudeContextDetail(usage, category));
}
