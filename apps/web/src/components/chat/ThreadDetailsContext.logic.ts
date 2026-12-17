import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  ContextItemCategoryId,
  type ContextBreakdownCategoryId,
  type ContextBreakdownItem,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export type ContextActivity =
  | "idle"
  | "running"
  | "awaiting-approval"
  | "awaiting-input"
  | "unavailable";

export interface ContextBreakdownEntry {
  readonly name: string;
  readonly tokens: number;
  readonly percentage?: number;
  readonly deferred?: boolean;
  readonly hasItems?: boolean;
}

export interface ContextItem {
  readonly label: string;
  readonly tokens: number;
  readonly children?: readonly ContextItem[];
  readonly omittedCount?: number;
  readonly omittedTokens?: number;
}

export function contextItemOf(item: ContextBreakdownItem): ContextItem {
  return {
    label: item.label,
    tokens: item.tokens,
    ...(item.children === undefined ? {} : { children: item.children.map(contextItemOf) }),
    ...(item.omittedCount === undefined ? {} : { omittedCount: item.omittedCount }),
    ...(item.omittedTokens === undefined ? {} : { omittedTokens: item.omittedTokens }),
  };
}

export type ContextWindowUsage = Omit<ContextWindowSnapshot, "contextBreakdown"> & {
  readonly breakdown?: readonly ContextBreakdownEntry[];
};

const CATEGORY_NAMES: Readonly<Partial<Record<ContextBreakdownCategoryId, string>>> = {
  system_prompt: "System prompt",
  system_tools: "System tools",
  mcp_tools: "MCP tools",
  mcp_instructions: "MCP instructions",
  custom_agents: "Custom agents",
  memory_files: "Memory files",
  skills: "Skills",
  messages: "Messages",
  system_tools_deferred: "System tools",
  mcp_tools_deferred: "MCP tools",
  context_files: "Context files",
  tools: "Tools",
  memory: "Memory",
  responses: "Kiro responses",
  prompts: "Your prompts",
  session_files: "Session files",
};

export function contextWindowUsageOf(
  snapshot: ContextWindowSnapshot | null,
): ContextWindowUsage | null {
  if (snapshot === null) return null;
  const { contextBreakdown, ...usage } = snapshot;
  if (contextBreakdown == null) return usage;
  const breakdown = contextBreakdown.categories.flatMap((category) => {
    const name = CATEGORY_NAMES[category.id];
    if (name === undefined || (category.kind !== "used" && category.kind !== "deferred")) return [];
    return [
      {
        name,
        tokens: category.tokens,
        ...(category.percent === undefined ? {} : { percentage: category.percent }),
        ...(category.hasItems === true ? { hasItems: true } : {}),
        ...(category.kind === "deferred" ? { deferred: true } : {}),
      },
    ];
  });
  return { ...usage, breakdown };
}

const isItemCategoryId = Schema.is(ContextItemCategoryId);

export function contextItemCategoryId(name: string): ContextItemCategoryId | null {
  const id = Object.entries(CATEGORY_NAMES).find(
    ([candidate, label]) => label === name && !candidate.endsWith("_deferred"),
  )?.[0];
  return isItemCategoryId(id) ? id : null;
}

export type ContextTone = "error" | "warning" | null;

export type ContextColour =
  | "chart-1"
  | "chart-2"
  | "chart-3"
  | "chart-4"
  | "chart-5"
  | "chart-6"
  | "chart-muted-1"
  | "chart-muted-2";

export interface ContextSegment {
  readonly id: string;
  readonly tokens: number;
  readonly widthPercent: number;
  readonly colour: ContextColour;
}

export interface ContextRow {
  readonly id: string;
  readonly tokens: number;
  readonly percent: number | null;
  readonly colour: ContextColour;
  readonly hasItems: boolean;
}

export interface ContextSplit {
  readonly input: number;
  readonly cached: number | null;
  readonly output: number;
  readonly reasoning: number | null;
}

export type ContextView =
  | { readonly kind: "empty"; readonly reason: "awaiting-first-turn" | "not-reported" }
  | {
      readonly kind: "reported";
      readonly usedTokens: number;
      readonly maxTokens: number | null;
      readonly usedPercent: number | null;
      readonly tone: ContextTone;
      readonly threshold: { readonly tokens: number; readonly percent: number } | null;
      readonly segments: readonly ContextSegment[];
      readonly rows: readonly ContextRow[];
      readonly free: { readonly tokens: number; readonly percent: number } | null;
      readonly deferred: readonly { readonly id: string; readonly tokens: number }[];
      readonly split: ContextSplit | null;
    };

export function contextTone(usedPercentage: number | null): ContextTone {
  if (usedPercentage === null) return null;
  if (usedPercentage >= 90) return "error";
  return usedPercentage >= 80 ? "warning" : null;
}

const CATEGORY_COLOURS: Readonly<Record<string, ContextColour>> = {
  Messages: "chart-1",
  "System tools": "chart-2",
  "MCP tools": "chart-3",
  "Custom agents": "chart-4",
  "Memory files": "chart-5",
  Skills: "chart-6",
  "System prompt": "chart-muted-1",
  "MCP instructions": "chart-muted-2",
  "Kiro responses": "chart-1",
  Tools: "chart-2",
  "Session files": "chart-4",
  Memory: "chart-5",
  "Context files": "chart-6",
  "Your prompts": "chart-muted-1",
};

export function categoryColour(name: string): ContextColour {
  return CATEGORY_COLOURS[name] ?? "chart-muted-1";
}

const NOT_USED_ROWS: ReadonlySet<string> = new Set(["Free space", "Autocompact buffer"]);

const percentOf = (tokens: number, maxTokens: number | null): number | null =>
  maxTokens === null ? null : (tokens / maxTokens) * 100;

function resolveThreshold(usage: ContextWindowUsage, maxTokens: number | null) {
  const tokens = usage.autoCompactThreshold ?? null;
  if (maxTokens === null || tokens === null || tokens <= 0 || tokens >= maxTokens) return null;
  return { tokens, percent: Math.round((tokens / maxTokens) * 100) };
}

function resolveSplit(usage: ContextWindowUsage): ContextSplit | null {
  if (usage.inputTokens == null || usage.outputTokens == null) return null;
  return {
    input: usage.inputTokens,
    cached: usage.cachedInputTokens ?? null,
    output: usage.outputTokens,
    reasoning: usage.reasoningOutputTokens ?? null,
  };
}

function splitSegments(split: ContextSplit, maxTokens: number | null): ContextSegment[] {
  const cached = Math.min(split.cached ?? 0, split.input);
  const parts: readonly (readonly [string, number, ContextColour])[] = [
    ["input-new", split.input - cached, "chart-1"],
    ["input-cached", cached, "chart-2"],
    ["output", split.output, "chart-3"],
  ];
  return parts
    .filter(([, tokens]) => tokens > 0)
    .map(([id, tokens, colour]) => ({
      id,
      tokens,
      widthPercent: percentOf(tokens, maxTokens) ?? 0,
      colour,
    }));
}

export function resolveContextView(
  usage: ContextWindowUsage | null,
  turnsCompleted: number,
): ContextView {
  if (usage === null) {
    return { kind: "empty", reason: turnsCompleted === 0 ? "awaiting-first-turn" : "not-reported" };
  }
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const usedPercent = usage.usedPercentage === null ? null : clampPercent(usage.usedPercentage);
  const entries = usage.breakdown ?? [];
  const rows: ContextRow[] = entries
    .filter((entry) => !entry.deferred && !NOT_USED_ROWS.has(entry.name))
    .map((entry) => ({
      id: entry.name,
      tokens: entry.tokens,
      percent: entry.percentage ?? percentOf(entry.tokens, maxTokens),
      colour: categoryColour(entry.name),
      hasItems: entry.hasItems === true,
    }));
  const split = rows.length === 0 ? resolveSplit(usage) : null;
  const segments =
    split !== null
      ? splitSegments(split, maxTokens)
      : rows.length > 0
        ? rows
            .filter((row) => row.tokens > 0)
            .map((row) => ({
              id: row.id,
              tokens: row.tokens,
              widthPercent: row.percent ?? 0,
              colour: row.colour,
            }))
        : usage.usedTokens > 0
          ? [
              {
                id: "used",
                tokens: usage.usedTokens,
                widthPercent: usedPercent ?? 0,
                colour: "chart-1" as const,
              },
            ]
          : [];
  const usedFromRows = rows.reduce((sum, row) => sum + row.tokens, 0);
  const freeTokens = maxTokens === null ? null : Math.max(0, maxTokens - usage.usedTokens);
  return {
    kind: "reported",
    usedTokens: usage.usedTokens,
    maxTokens,
    usedPercent,
    tone: contextTone(usedPercent),
    threshold: resolveThreshold(usage, maxTokens),
    segments,
    rows,
    free:
      rows.length > 0 && maxTokens !== null && freeTokens !== null && usedFromRows <= maxTokens
        ? { tokens: freeTokens, percent: (freeTokens / maxTokens) * 100 }
        : null,
    deferred: entries
      .filter((entry) => entry.deferred === true)
      .map((entry) => ({ id: entry.name, tokens: entry.tokens })),
    split,
  };
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

const shareFormats = new Map<string, Intl.NumberFormat>();

export function formatContextShare(percent: number, locale: string | undefined): string {
  if (percent === 0) return "0%";
  const key = locale ?? "";
  let format = shareFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    shareFormats.set(key, format);
  }
  return `${format.format(percent)}%`;
}

/** What identifies one report: a render that rebuilds the same figures is not a new report. */
export function contextReportKey(usage: ContextWindowUsage | null): string {
  return usage === null
    ? "none"
    : `${usage.updatedAt}|${usage.usedTokens}|${usage.maxTokens ?? ""}`;
}

export function resolveContextActivity(input: {
  readonly working: boolean;
  readonly approvalPending: boolean;
  readonly inputPending: boolean;
  readonly unavailable: boolean;
}): ContextActivity {
  if (input.approvalPending) return "awaiting-approval";
  if (input.inputPending) return "awaiting-input";
  if (input.working) return "running";
  return input.unavailable ? "unavailable" : "idle";
}

/** Distinct finished runs: the run in flight is not a turn the provider could have reported on. */
export function completedRunCount(
  entries: ReadonlyArray<{ readonly item: { readonly runId: string | null } }>,
  activeRunId: string | null | undefined,
): number {
  const runs = new Set<string>();
  for (const { item } of entries) {
    if (item.runId !== null && item.runId !== activeRunId) runs.add(item.runId);
  }
  return runs.size;
}

const ContextItemsFailure = Schema.Literals(["session_closed", "unsupported", "failed"]);

/** Why one category's items did not load: only `failed` can come right on a retry. */
export type ContextItemsFailure = typeof ContextItemsFailure.Type;

/** What a loader throws for a failed request, with the reason and nothing of the provider's text. */
export class ContextItemsLoadError extends Schema.TaggedError<ContextItemsLoadError>()(
  "ContextItemsLoadError",
  { reason: ContextItemsFailure },
) {
  override get message(): string {
    return "The context window detail request failed";
  }
}
