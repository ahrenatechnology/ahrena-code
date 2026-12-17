import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  ForwardCompatibleArray,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** Claude's row ids, then Kiro's. A provider reports the rows it has and no others. */
export const ContextBreakdownCategoryId = Schema.Literals([
  "system_prompt",
  "system_tools",
  "mcp_tools",
  "mcp_instructions",
  "custom_agents",
  "memory_files",
  "skills",
  "messages",
  "autocompact_buffer",
  "compact_buffer",
  "free_space",
  "system_tools_deferred",
  "mcp_tools_deferred",
  "context_files",
  "tools",
  "memory",
  "responses",
  "prompts",
  "session_files",
]);
export type ContextBreakdownCategoryId = typeof ContextBreakdownCategoryId.Type;

/** `used` fills the window; `free` is what is left; `buffer` is the compaction reserve; `deferred` is out of the window. */
export const ContextBreakdownKind = Schema.Literals(["used", "free", "buffer", "deferred"]);
export type ContextBreakdownKind = typeof ContextBreakdownKind.Type;

export const ContextBreakdownCategory = Schema.Struct({
  id: ContextBreakdownCategoryId,
  kind: ContextBreakdownKind,
  tokens: NonNegativeInt,
  percent: Schema.optional(
    Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  hasItems: Schema.optional(Schema.Boolean),
});
export type ContextBreakdownCategory = typeof ContextBreakdownCategory.Type;

const ContextBreakdownCoverage = Schema.String.pipe(
  Schema.decodeTo(Schema.Literals(["full", "partial"]), {
    decode: SchemaGetter.transform((value): "full" | "partial" =>
      value === "full" ? "full" : "partial",
    ),
    encode: SchemaGetter.passthrough(),
  }),
);

/**
 * Rows only: the items behind a row never ride on a snapshot, they come from
 * `ContextWindowDetailResult`. `partial` is a provider that reports some rows of its scheme.
 * A row this client does not know is dropped and an unknown coverage reads as `partial`, so a
 * provider that adds a row never stops a stored snapshot from decoding.
 */
export const ContextBreakdown = Schema.Struct({
  coverage: ContextBreakdownCoverage,
  categories: ForwardCompatibleArray(ContextBreakdownCategory).check(Schema.isMaxLength(32)),
});
export type ContextBreakdown = typeof ContextBreakdown.Type;

/** The rows that can have items behind them. */
export const ContextItemCategoryId = Schema.Literals([
  "mcp_tools",
  "custom_agents",
  "memory_files",
  "skills",
  "context_files",
  "session_files",
]);
export type ContextItemCategoryId = typeof ContextItemCategoryId.Type;

const ItemLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const MAX_ITEMS = 500;

export const ContextBreakdownLeafItem = Schema.Struct({
  label: ItemLabel,
  tokens: NonNegativeInt,
});

/** A memory file, an agent, a skill, or an MCP server with its tools under `children`. */
export const ContextBreakdownItem = Schema.Struct({
  ...ContextBreakdownLeafItem.fields,
  children: Schema.optional(
    Schema.Array(ContextBreakdownLeafItem).check(Schema.isMaxLength(MAX_ITEMS)),
  ),
  omittedCount: Schema.optional(NonNegativeInt),
  omittedTokens: Schema.optional(NonNegativeInt),
});
export type ContextBreakdownItem = typeof ContextBreakdownItem.Type;

export const ContextWindowDetailInput = Schema.Struct({
  threadId: ThreadId,
  category: ContextItemCategoryId,
});
export type ContextWindowDetailInput = typeof ContextWindowDetailInput.Type;

export const ContextWindowDetailResult = Schema.Struct({
  category: ContextItemCategoryId,
  items: Schema.Array(ContextBreakdownItem).check(Schema.isMaxLength(MAX_ITEMS)),
});
export type ContextWindowDetailResult = typeof ContextWindowDetailResult.Type;

/**
 * Carries a reason and nothing from the provider: its error text stays on the server.
 * `unavailable` is a read that failed and may succeed again; `session_closed` is a thread whose
 * session was released with nothing kept from its last turn, so only a new message refreshes it;
 * `unsupported` is a row the provider has no items for.
 */
export class ContextWindowDetailError extends Schema.TaggedError<ContextWindowDetailError>()(
  "ContextWindowDetailError",
  { reason: Schema.Literals(["unavailable", "session_closed", "unsupported"]) },
) {
  override get message(): string {
    return "Could not read the context window detail.";
  }
}

export const CONTEXT_WINDOW_WS_METHODS = {
  detail: "threads.contextWindowDetail",
} as const;

export const WsContextWindowDetailRpc = Rpc.make(CONTEXT_WINDOW_WS_METHODS.detail, {
  payload: ContextWindowDetailInput,
  success: ContextWindowDetailResult,
  error: Schema.Union([ContextWindowDetailError, EnvironmentAuthorizationError]),
});
