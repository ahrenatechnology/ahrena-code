import type {
  UsageCount,
  UsageSpender,
  UsageThread,
} from "@t3tools/source-control-core/server/SourceControlUsage";
import type { ThreadId } from "@t3tools/contracts";

const HOUR_MS = 3_600_000;
// Threads past the cap count as unattributed, and each keeps its first paths.
const MAX_THREADS = 200;
const MAX_PATHS = 50;
const MAX_PATH_LENGTH = 256;

interface ThreadSpend {
  readonly tools: ReadonlyMap<string, UsageCount>;
  readonly paths: ReadonlySet<string>;
}

/** One clock hour of spend; the previous hour is dropped, not kept. */
export interface SpendHour {
  readonly startedAt: number;
  readonly threads: ReadonlyMap<ThreadId, ThreadSpend>;
  readonly unattributed: UsageCount;
}

const emptyHour = (startedAt: number): SpendHour => ({
  startedAt,
  threads: new Map(),
  unattributed: { requests: 0, points: 0 },
});

export const initialHour = emptyHour(0);

export const hourAt = (current: SpendHour, now: number): SpendHour => {
  const startedAt = Math.floor(now / HOUR_MS) * HOUR_MS;
  return current.startedAt === startedAt ? current : emptyHour(startedAt);
};

const add = (count: UsageCount | undefined, points: number): UsageCount => ({
  requests: (count?.requests ?? 0) + 1,
  points: (count?.points ?? 0) + points,
});

const withThread = (
  hour: SpendHour,
  threadId: ThreadId,
  change: (spend: ThreadSpend) => ThreadSpend,
): SpendHour | undefined => {
  const spend = hour.threads.get(threadId);
  if (spend === undefined && hour.threads.size >= MAX_THREADS) return undefined;
  return {
    ...hour,
    threads: new Map(hour.threads).set(
      threadId,
      change(spend ?? { tools: new Map(), paths: new Set() }),
    ),
  };
};

export const addRequest = (
  hour: SpendHour,
  spender: UsageSpender | undefined,
  points: number,
): SpendHour =>
  (spender &&
    withThread(hour, spender.threadId, (spend) => ({
      ...spend,
      tools: new Map(spend.tools).set(spender.tool, add(spend.tools.get(spender.tool), points)),
    }))) ?? { ...hour, unattributed: add(hour.unattributed, points) };

export const addPath = (
  hour: SpendHour,
  spender: UsageSpender | undefined,
  path: string,
): SpendHour => {
  // A query string can carry a token or a search term.
  const bare = path.split(/[?#]/u, 1)[0]!.slice(0, MAX_PATH_LENGTH);
  return (
    (spender &&
      withThread(hour, spender.threadId, (spend) =>
        spend.paths.size >= MAX_PATHS ? spend : { ...spend, paths: new Set(spend.paths).add(bare) },
      )) ??
    hour
  );
};

const spent = (count: UsageCount) => count.points + count.requests;

export const spendByThread = (hour: SpendHour): ReadonlyArray<UsageThread> =>
  Array.from(hour.threads, ([threadId, spend]) => {
    const tools = Array.from(spend.tools, ([tool, count]) => ({ tool, ...count })).sort(
      (left, right) => spent(right) - spent(left),
    );
    return {
      threadId,
      requests: tools.reduce((total, tool) => total + tool.requests, 0),
      points: tools.reduce((total, tool) => total + tool.points, 0),
      tools,
      paths: [...spend.paths],
    };
  }).sort((left, right) => spent(right) - spent(left));
