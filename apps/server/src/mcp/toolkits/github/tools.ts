import { McpCapabilityUnavailableError, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Count = { requests: Schema.Int, points: Schema.Int };

export const GitHubQuotaResult = Schema.Struct({
  observed: Schema.Boolean,
  hourStartedAt: Schema.optional(Schema.String),
  balances: Schema.Array(
    Schema.Struct({
      host: Schema.String,
      source: Schema.optional(Schema.String),
      login: Schema.optional(Schema.String),
      resource: Schema.String,
      limit: Schema.Int,
      remaining: Schema.Int,
      resetAt: Schema.String,
      paused: Schema.Literals(["no", "background", "all"]),
      pausedUntil: Schema.optional(Schema.String),
    }),
  ),
  threads: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      ...Count,
      tools: Schema.Array(Schema.Struct({ tool: Schema.String, ...Count })),
      paths: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
  otherThreadsHidden: Schema.optional(Schema.Int),
  unattributed: Schema.Struct(Count),
});

const GitHubQuotaTool = Tool.make("github_quota", {
  description:
    "GitHub quota left per credential (login only for thread agents) and the top threads by spend this clock hour, as this server saw it; asks GitHub nothing. points is the GraphQL query cost; mutations and REST count only as requests; a shared request counts for its first caller.",
  success: GitHubQuotaResult,
  failure: McpCapabilityUnavailableError,
  dependencies: [McpInvocationContext.McpInvocationContext],
})
  .annotate(Tool.Title, "Read GitHub quota")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const GitHubToolkit = Toolkit.make(GitHubQuotaTool);
