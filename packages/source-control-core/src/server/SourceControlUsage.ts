import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** The agent tool call a host request is made for. */
export interface UsageSpender {
  readonly threadId: ThreadId;
  readonly tool: string;
}

/**
 * Undefined outside a thread's tool call. A request several callers share (a cached read, a
 * GraphQL batch) runs with the context of the one that started it, so it is charged once.
 * Fibers inherit it: provide undefined around anything that outlives the call.
 */
export const Spender = Context.Reference<UsageSpender | undefined>(
  "@t3tools/source-control-core/server/SourceControlUsage/Spender",
  { defaultValue: () => undefined },
);

export interface UsageCount {
  readonly requests: number;
  readonly points: number;
}

export interface UsageThread extends UsageCount {
  readonly threadId: ThreadId;
  readonly tools: ReadonlyArray<UsageCount & { readonly tool: string }>;
  readonly paths: ReadonlyArray<string>;
}

/** One credential's quota for one resource, identified without its token. */
export interface UsageBalance {
  readonly host: string;
  readonly source?: string;
  readonly login?: string;
  readonly resource: string;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: number;
  /** `background` stops unprompted reads only; `all` stops every request. */
  readonly paused?: "background" | "all";
  readonly pausedUntil?: number;
}

export interface SourceControlUsageReport {
  readonly hourStartedAt: number;
  readonly balances: ReadonlyArray<UsageBalance>;
  /** Highest spend first. */
  readonly threads: ReadonlyArray<UsageThread>;
  /** Requests no thread's tool call made, this hour. */
  readonly unattributed: UsageCount;
}

/** What a driver has seen of its host's quota. Held in memory; reading it sends nothing. */
export interface SourceControlUsage {
  readonly report: Effect.Effect<SourceControlUsageReport>;
  /** Notes an API path the current spender read this hour. */
  readonly recordPath: (path: string) => Effect.Effect<void>;
}
