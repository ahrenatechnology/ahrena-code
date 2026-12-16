import type { ContextBreakdownItem } from "@t3tools/contracts";

const MAX_CONTEXT_ITEMS = 500;
const MAX_CONTEXT_LABEL = 512;

type Leaves = NonNullable<ContextBreakdownItem["children"]>;

/** A label never carries a path: the last segment of either separator style is all that is kept. */
export function contextItemLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const segments = raw.trim().split(/[\\/]/u);
  const last = segments.findLast((segment) => segment.trim().length > 0)?.trim();
  return last === undefined || last.length === 0
    ? undefined
    : last.slice(0, MAX_CONTEXT_LABEL).trim();
}

export function contextTokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

/** Keeps the largest entries up to the contract's limit; the rest are counted, not listed. */
export function capContextLeaves(entries: ReadonlyArray<{ label: unknown; tokens: unknown }>): {
  readonly leaves: Leaves;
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

export function capContextItems(
  items: ReadonlyArray<ContextBreakdownItem>,
): ReadonlyArray<ContextBreakdownItem> {
  return [...items].sort((left, right) => right.tokens - left.tokens).slice(0, MAX_CONTEXT_ITEMS);
}
