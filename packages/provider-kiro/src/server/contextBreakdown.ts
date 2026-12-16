import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownCategoryId,
  ContextItemCategoryId,
  ContextWindowDetailResult,
} from "@t3tools/contracts";
import { capContextLeaves, contextItemLabel } from "@t3tools/shared/contextBreakdownItems";
import * as Schema from "effect/Schema";

const KiroNumber = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));

const KiroCategory = Schema.Struct({
  tokens: KiroNumber,
  percent: Schema.optional(KiroNumber),
  items: Schema.optional(Schema.Array(Schema.Unknown)),
});

const KiroItem = Schema.Struct({
  name: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  tokens: KiroNumber,
});

const decodeCategory = Schema.decodeUnknownOption(KiroCategory);
const decodeItem = Schema.decodeUnknownOption(KiroItem);

/** Kiro's key for each row, in the order Kiro lists them. */
const KIRO_ROWS: ReadonlyArray<readonly [string, ContextBreakdownCategoryId]> = [
  ["contextFiles", "context_files"],
  ["tools", "tools"],
  ["memory", "memory"],
  ["kiroResponses", "responses"],
  ["yourPrompts", "prompts"],
  ["sessionFiles", "session_files"],
];

const KIRO_ITEM_ROWS: Partial<Record<ContextItemCategoryId, string>> = {
  context_files: "contextFiles",
  session_files: "sessionFiles",
};

function reported(breakdown: unknown, key: string) {
  if (typeof breakdown !== "object" || breakdown === null) return undefined;
  const decoded = decodeCategory(Reflect.get(breakdown, key));
  return decoded._tag === "Some" ? decoded.value : undefined;
}

/** `_meta.kiro.breakdown` is unknown input: a row that does not decode is a row Kiro did not report. */
export function kiroContextBreakdown(breakdown: unknown): ContextBreakdown | undefined {
  const categories: ContextBreakdownCategory[] = [];
  for (const [key, id] of KIRO_ROWS) {
    const row = reported(breakdown, key);
    if (row === undefined) continue;
    categories.push({
      id,
      kind: "used",
      tokens: Math.round(row.tokens),
      ...(row.percent === undefined ? {} : { percent: row.percent }),
      ...((row.items?.length ?? 0) > 0 ? { hasItems: true } : {}),
    });
  }
  return categories.length === 0 ? undefined : { coverage: "partial", categories };
}

// A file is shown by its name: its path is the machine Kiro ran on.
export function kiroContextDetail(
  breakdown: unknown,
  category: ContextItemCategoryId,
): ContextWindowDetailResult | undefined {
  const key = KIRO_ITEM_ROWS[category];
  const row = key === undefined ? undefined : reported(breakdown, key);
  if (row === undefined) return undefined;
  const files = (row.items ?? []).flatMap((raw) => {
    const item = decodeItem(raw);
    return item._tag === "Some"
      ? [{ label: contextItemLabel(item.value.name ?? item.value.path), tokens: item.value.tokens }]
      : [];
  });
  return { category, items: capContextLeaves(files).leaves };
}
