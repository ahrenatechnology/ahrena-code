import type { SourceControlUsageReport } from "@t3tools/source-control-core/server/SourceControlUsage";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as SourceControlDrivers from "../../../sourceControl/builtInDrivers.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { GitHubToolkit } from "./tools.ts";

const TOP_THREADS = 10;
const TOP_PATHS = 10;

const iso = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));

const view = (
  report: SourceControlUsageReport,
  caller: McpInvocationContext.McpInvocationScope,
) => {
  // Other threads are named only to callers that may read threads.
  const visible = caller.capabilities.has("orchestration")
    ? report.threads
    : report.threads.filter((thread) => thread.threadId === caller.thread?.threadId);
  const hidden = report.threads.length - visible.length;
  const named = McpInvocationContext.seesCredentialLogins(caller);
  return {
    observed:
      report.balances.length > 0 || report.threads.length > 0 || report.unattributed.requests > 0,
    hourStartedAt: iso(report.hourStartedAt),
    balances: report.balances.map(({ resetAt, paused, pausedUntil, login, ...balance }) => ({
      ...balance,
      ...(named && login !== undefined ? { login } : {}),
      resetAt: iso(resetAt),
      paused: paused ?? ("no" as const),
      ...(pausedUntil === undefined ? {} : { pausedUntil: iso(pausedUntil) }),
    })),
    threads: visible.slice(0, TOP_THREADS).map(({ paths, ...thread }) => ({
      ...thread,
      // A path can name the login, as in `/repos/{owner}/{repo}/collaborators/{login}`.
      ...(named && paths.length > 0 ? { paths: paths.slice(0, TOP_PATHS) } : {}),
    })),
    ...(hidden === 0 ? {} : { otherThreadsHidden: hidden }),
    unattributed: report.unattributed,
  };
};

const nothingObserved = {
  observed: false,
  balances: [],
  threads: [],
  unattributed: { requests: 0, points: 0 },
};

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlDrivers.SourceControlDrivers;
  return {
    github_quota: McpToolAccess.reads(
      Effect.fnUntraced(function* () {
        const caller = yield* McpInvocationContext.requireMcpCapability("pull-requests");
        // Loaded drivers only: one not built yet has observed nothing.
        const usage = drivers.loaded().find((driver) => driver.usage !== undefined)?.usage;
        return usage === undefined ? nothingObserved : view(yield* usage.report, caller);
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof GitHubToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(GitHubToolkit, make);
