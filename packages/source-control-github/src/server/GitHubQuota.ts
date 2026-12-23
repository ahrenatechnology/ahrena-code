import { SourceControlProviderKind } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import {
  Spender,
  type SourceControlUsageReport,
  type UsageBalance,
} from "@t3tools/source-control-core/server/SourceControlUsage";

import * as GitHubSpend from "./gitHubSpend.ts";

const RESERVE_RATIO = 0.1;
// Any host or proxy shapes these headers, so what is held for `report` is bounded.
export const REPORT_HORIZON_MS = 86_400_000;
const MAX_BALANCES = 100;
const MAX_WINDOWS = 4;
const RESOURCE_NAME = /^[a-z][a-z0-9_-]{0,63}$/u;

type GitHubQuotaResource = string;

interface QuotaSnapshot {
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtMs: number;
}

function quotaFromHeaders(
  headers: Readonly<Record<string, string | undefined>>,
): (QuotaSnapshot & { readonly resource: GitHubQuotaResource }) | null {
  const resource = headers["x-ratelimit-resource"]?.trim();
  const limit = Number(headers["x-ratelimit-limit"]);
  const remaining = Number(headers["x-ratelimit-remaining"]?.trim() || undefined);
  const reset = Number(headers["x-ratelimit-reset"]);
  if (
    !resource ||
    !Number.isFinite(limit) ||
    limit <= 0 ||
    !Number.isFinite(remaining) ||
    remaining < 0 ||
    !Number.isFinite(reset)
  ) {
    return null;
  }
  return { resource, limit, remaining, resetAtMs: reset * 1_000 };
}

/** Whether a tool can show this answer; `admit` still honors one it cannot. */
const isReportable = (
  { resource, limit, remaining, resetAtMs }: QuotaSnapshot & { readonly resource: string },
  now: number,
): boolean =>
  RESOURCE_NAME.test(resource) &&
  Number.isSafeInteger(limit) &&
  Number.isSafeInteger(remaining) &&
  resetAtMs - now <= REPORT_HORIZON_MS;

const isLow = ({ limit, remaining }: QuotaSnapshot) => remaining < limit * RESERVE_RATIO;

const byPressure = (left: QuotaSnapshot, right: QuotaSnapshot) =>
  left.remaining / left.limit - right.remaining / right.limit;

/** Where an answered credential came from: never its token. */
interface QuotaHolder {
  readonly source?: string;
  readonly account?: string;
}

/** The live windows of one credential's quota, as last seen. `scope` never leaves the server. */
interface Balance {
  readonly host: string;
  readonly source?: string;
  readonly login?: string;
  readonly resource: GitHubQuotaResource;
  readonly scope: string;
  /** Nearest to stopping requests first. */
  readonly windows: ReadonlyArray<QuotaSnapshot>;
}

/** Without reset windows, and without rows that have none left. */
const liveBalances = (current: ReadonlyMap<string, Balance>, now: number) =>
  new Map(
    Array.from(current).flatMap(([key, balance]) => {
      const windows = balance.windows.filter((window) => window.resetAtMs > now);
      return windows.length === 0 ? [] : [[key, { ...balance, windows }] as const];
    }),
  );

interface QuotaReport extends Omit<SourceControlUsageReport, "balances"> {
  readonly balances: ReadonlyArray<UsageBalance & { readonly scope: string }>;
}

/** The window nearest to stopping requests, with what `admit` would do about it. */
function balanceRow({ windows, ...balance }: Balance) {
  const [lowest] = windows;
  if (lowest === undefined) return [];
  const low = windows.filter(isLow);
  const spent = low.filter((window) => window.remaining === 0);
  // As `admit` does, a pause lasts until the last window causing it resets.
  const holding = spent.length > 0 ? spent : low;
  return [
    {
      ...balance,
      limit: lowest.limit,
      remaining: lowest.remaining,
      resetAt: lowest.resetAtMs,
      ...(holding.length === 0
        ? {}
        : {
            paused: spent.length > 0 ? ("all" as const) : ("background" as const),
            pausedUntil: Math.max(...holding.map((window) => window.resetAtMs)),
          }),
    },
  ];
}

/** Local debits would drift: 304s and requests that never reach GitHub spend nothing. */
export class GitHubQuota extends Context.Service<
  GitHubQuota,
  {
    readonly admit: (
      host: string,
      resource: GitHubQuotaResource,
      options?: { readonly allowReserve: boolean },
    ) => Effect.Effect<void, SourceControlRateLimit.SourceControlRateLimitPausedError>;
    /** Returns the exhausted resource when a live window reports zero. */
    readonly observe: (
      host: string,
      headers: Readonly<Record<string, string | undefined>>,
      holder?: QuotaHolder,
    ) => Effect.Effect<GitHubQuotaResource | undefined>;
    /**
     * Counts one request sent, against the current `Spender`. `points` is the cost GitHub put
     * in a GraphQL query's answer: the shared `x-ratelimit-used` counter also moves with
     * concurrent requests, other clients and window resets.
     */
    readonly record: (points?: number) => Effect.Effect<void>;
    readonly recordPath: (path: string) => Effect.Effect<void>;
    readonly report: Effect.Effect<QuotaReport>;
  }
>()("@t3tools/source-control-github/server/GitHubQuota") {}

const make = Effect.gen(function* () {
  const lowBalances = yield* Ref.make<ReadonlyMap<string, ReadonlyArray<QuotaSnapshot>>>(new Map());
  const balances = yield* Ref.make<ReadonlyMap<string, Balance>>(new Map());
  const spend = yield* Ref.make(GitHubSpend.initialHour);
  const keyOf = (host: string, resource: string, scope: string) =>
    `${host.trim().toLowerCase()}\0${resource}\0${scope}`;

  const admit: GitHubQuota["Service"]["admit"] = Effect.fn("GitHubQuota.admit")(
    function* (host, resource, options) {
      const now = yield* Clock.currentTimeMillis;
      const key = keyOf(host, resource, yield* SourceControlRateLimit.CredentialScope);
      const windows = (yield* Ref.get(lowBalances)).get(key);
      if (windows === undefined) return;
      let retryAt = now;
      for (const snapshot of windows) {
        if (options?.allowReserve && snapshot.remaining > 0) continue;
        retryAt = Math.max(retryAt, snapshot.resetAtMs);
      }
      if (retryAt === now) return;
      return yield* new SourceControlRateLimit.SourceControlRateLimitPausedError({
        provider: SourceControlProviderKind.make("github"),
        host: host.trim().toLowerCase(),
        resource,
        retryAt,
      });
    },
  );

  // Keyed by who the credential is, not its fingerprint: a renewed app token is the same row.
  const remember = (
    host: string,
    quota: QuotaSnapshot & { readonly resource: GitHubQuotaResource },
    scope: string,
    holder: QuotaHolder | undefined,
    now: number,
  ) =>
    Ref.update(balances, (current) => {
      const { resource, limit, remaining, resetAtMs } = quota;
      const name = host.trim().toLowerCase();
      const key = [name, holder?.source, holder?.account, resource].join("\0");
      const next = liveBalances(current, now);
      const live = next.get(key)?.windows ?? [];
      const same = live.find((window) => window.resetAtMs === resetAtMs);
      // Reinserted, so the row heard from longest ago is the first to go.
      next.delete(key);
      next.set(key, {
        host: name,
        ...(holder?.source === undefined ? {} : { source: holder.source }),
        ...(holder?.account === undefined ? {} : { login: holder.account }),
        resource,
        scope,
        windows: [
          ...live.filter((window) => window !== same),
          // Spend only goes up within a window, so a higher balance is a late answer.
          { limit, resetAtMs, remaining: Math.min(remaining, same?.remaining ?? remaining) },
        ]
          .sort(byPressure)
          .slice(0, MAX_WINDOWS),
      });
      if (next.size > MAX_BALANCES) next.delete(next.keys().next().value!);
      return next;
    });

  const record: GitHubQuota["Service"]["record"] = Effect.fnUntraced(function* (points) {
    const now = yield* Clock.currentTimeMillis;
    const spender = yield* Spender;
    yield* Ref.update(spend, (current) =>
      GitHubSpend.addRequest(GitHubSpend.hourAt(current, now), spender, points ?? 0),
    );
  });

  const recordPath: GitHubQuota["Service"]["recordPath"] = Effect.fnUntraced(function* (path) {
    const now = yield* Clock.currentTimeMillis;
    const spender = yield* Spender;
    yield* Ref.update(spend, (current) =>
      GitHubSpend.addPath(GitHubSpend.hourAt(current, now), spender, path),
    );
  });

  const report: GitHubQuota["Service"]["report"] = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const hour = GitHubSpend.hourAt(yield* Ref.get(spend), now);
    return {
      hourStartedAt: hour.startedAt,
      balances: Array.from(
        yield* Ref.updateAndGet(balances, (current) => liveBalances(current, now)),
      )
        .sort(([left], [right]) => left.localeCompare(right))
        .flatMap(([, balance]) => balanceRow(balance)),
      threads: GitHubSpend.spendByThread(hour),
      unattributed: hour.unattributed,
    };
  }).pipe(Effect.withSpan("GitHubQuota.report"));

  const observe: GitHubQuota["Service"]["observe"] = Effect.fn("GitHubQuota.observe")(
    function* (host, headers, holder) {
      const quota = quotaFromHeaders(headers);
      if (quota === null) return;
      const now = yield* Clock.currentTimeMillis;
      if (quota.resetAtMs <= now) return;
      const scope = yield* SourceControlRateLimit.CredentialScope;
      if (isReportable(quota, now)) yield* remember(host, quota, scope, holder, now);
      const key = keyOf(host, quota.resource, scope);
      const low = isLow(quota);
      yield* Ref.update(lowBalances, (current) => {
        if (!low && !current.has(key)) return current;
        // GitHub can alternate between live reset windows for the same credential.
        // A healthy balance in one window must not hide an exhausted one in another.
        const previous = current.get(key) ?? [];
        const sameWindow = previous.find((entry) => entry.resetAtMs === quota.resetAtMs);
        // A higher balance can be a delayed response. Only reset can lift a pause.
        if (sameWindow && (!low || sameWindow.remaining === 0)) return current;
        const windows = previous.filter(
          (entry) => entry.resetAtMs > now && entry.resetAtMs !== quota.resetAtMs,
        );
        if (low) windows.push(quota);
        const next = new Map(current);
        if (windows.length === 0) next.delete(key);
        else next.set(key, windows);
        return next;
      });
      return quota.remaining === 0 ? quota.resource : undefined;
    },
  );

  return GitHubQuota.of({ admit, observe, record, recordPath, report });
});

export const layer = Layer.effect(GitHubQuota, make);
