import { SourceControlProviderKind } from "@t3tools/contracts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type { SourceControlUsage } from "@t3tools/source-control-core/server/SourceControlUsage";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import * as GitHubQuota from "./GitHubQuota.ts";

const provider = SourceControlProviderKind.make("github");

/** The quota and spend GitHub requests have shown, with secondary-limit pauses added. */
export const make = Effect.gen(function* () {
  const quota = yield* GitHubQuota.GitHubQuota;
  const limits = yield* SourceControlRateLimit.SourceControlRateLimit;

  const report: SourceControlUsage["report"] = Effect.gen(function* () {
    const observed = yield* quota.report;
    const horizon = (yield* Clock.currentTimeMillis) + GitHubQuota.REPORT_HORIZON_MS;
    const balances = yield* Effect.forEach(observed.balances, ({ scope, ...balance }) =>
      limits.check({ provider, host: balance.host }).pipe(
        Effect.as(balance),
        Effect.catch((cooldown) =>
          Effect.succeed(
            balance.paused === "all"
              ? balance
              : {
                  ...balance,
                  paused: "background" as const,
                  // A host's `Retry-After` can lie past what a date holds.
                  pausedUntil: Math.min(
                    horizon,
                    Math.max(cooldown.retryAt, balance.pausedUntil ?? 0),
                  ),
                },
          ),
        ),
        // The scope is the token's fingerprint: it selects the pause and goes no further.
        Effect.provideService(SourceControlRateLimit.CredentialScope, scope),
      ),
    );
    return { ...observed, balances };
  }).pipe(Effect.withSpan("GitHubUsage.report"));

  return { report, recordPath: quota.recordPath } satisfies SourceControlUsage;
});
