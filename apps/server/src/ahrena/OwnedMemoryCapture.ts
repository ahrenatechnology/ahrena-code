// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous stable keys, as ownedMemoryScope.
import * as NodeCrypto from "node:crypto";
import type { OrchestrationV2StoredEvent, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { EventStoreV2 } from "../orchestration-v2/EventStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import { allowsAutoMemory, typedByPerson } from "./autoMemory.ts";
import * as ServerConfig from "../config.ts";
import { OwnedMemory, type HookBatchItem, type HookOutcome } from "./OwnedMemory.ts";
import { ownedMemoryScope } from "./ownedMemoryScope.ts";

const agents: Readonly<Record<string, string>> = {
  claudeAgent: "claude-code",
  codex: "codex",
  cursor: "cursor",
  grok: "grok",
  opencode: "opencode",
  antigravity: "antigravity-cli",
  kiro: "kiro-cli",
  pi: "pi",
};

export function captureAgent(driver: string | undefined): string {
  return (driver !== undefined && agents[driver]) || "other";
}

const settled = new Set(["completed", "failed", "cancelled", "interrupted"]);
const maxText = 4000;
const pageSize = 64;

const clip = (value: unknown): unknown => {
  if (value === undefined) return undefined;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text === undefined || text.length <= maxText ? value : text.slice(0, maxText);
};

export interface CaptureThread {
  readonly projectId: string;
  readonly cwd: string;
}

type TurnItem = Extract<
  OrchestrationV2StoredEvent["event"],
  { readonly type: "turn-item.updated" }
>["payload"];

function toolUse(item: TurnItem) {
  switch (item.type) {
    case "command_execution":
      return {
        name: item.type,
        input: item.input,
        response: { output: clip(item.output), exit_code: item.exitCode },
      };
    case "dynamic_tool":
      return {
        name: item.toolName ?? item.type,
        input: item.input,
        response: { output: clip(item.output) },
      };
    case "file_change":
      return {
        name: item.type,
        input: item.fileName,
        response: { additions: item.additions, deletions: item.deletions },
      };
    case "file_search":
      return {
        name: item.type,
        input: item.pattern,
        response: { results: item.results?.length ?? 0 },
      };
    case "web_search":
      return {
        name: item.type,
        input: item.patterns,
        response: { results: item.results?.length ?? 0 },
      };
    default:
      return undefined;
  }
}

type Capture = { readonly event: string; readonly identity: string; readonly data: object };

// The reply and reasoning are never mapped: no setting lets the person opt in to them yet.
function captureOf(stored: OrchestrationV2StoredEvent): Capture | undefined {
  const event = stored.event;
  switch (event.type) {
    case "turn-item.updated": {
      const item = event.payload;
      if (item.type === "user_message")
        return typedByPerson(item)
          ? { event: "user-prompt-submit", identity: item.id, data: { prompt: item.text } }
          : undefined;
      if (!settled.has(item.status)) return undefined;
      const tool = toolUse(item);
      if (!tool) return undefined;
      return {
        event: "post-tool-use",
        identity: item.id,
        data: {
          tool_name: tool.name,
          tool_input: clip(tool.input),
          tool_response: { status: item.status, ...tool.response },
        },
      };
    }
    case "run.updated":
      return settled.has(event.payload.status)
        ? { event: "stop", identity: event.payload.id, data: {} }
        : undefined;
    case "provider-session.detached":
      return { event: "session-end", identity: event.id, data: {} };
    default:
      return undefined;
  }
}

const ingestKey = (event: string, identity: string) =>
  `ahrena-${NodeCrypto.hash("sha256", `${event}:${identity}`, "hex").slice(0, 48)}`;

function captureItem(
  stored: OrchestrationV2StoredEvent,
  thread: CaptureThread,
): HookBatchItem | undefined {
  const capture = captureOf(stored);
  if (!capture) return undefined;
  const key = ingestKey(capture.event, capture.identity);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) return undefined;
  const query = new URLSearchParams({
    event: capture.event,
    agent: captureAgent(stored.event.driver),
    ...ownedMemoryScope(thread.projectId),
    source_event: capture.event,
    ingest_key: key,
  });
  return {
    url: `/hook?${query.toString()}`,
    body: { session_id: stored.event.threadId, cwd: thread.cwd, ...capture.data },
  };
}

export interface CapturePorts {
  readonly memory: Pick<OwnedMemory["Service"], "getStatus" | "getInstance">;
  readonly events: {
    readonly read: (
      afterSequence: number,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, "unavailable">;
    readonly latest: Effect.Effect<number, "unavailable">;
  };
  readonly threads: (threadId: string) => Effect.Effect<CaptureThread | undefined, "unavailable">;
  readonly cursor: {
    readonly load: Effect.Effect<number | undefined, "unavailable">;
    readonly save: (sequence: number) => Effect.Effect<void, "unavailable">;
  };
}

const finished = (outcome: HookOutcome) => outcome !== "unacknowledged";

export function makeCapture(ports: CapturePorts) {
  const send = (
    instance: Effect.Success<CapturePorts["memory"]["getInstance"]>,
    items: ReadonlyArray<HookBatchItem>,
  ): Effect.Effect<ReadonlyArray<HookOutcome>, "unavailable"> => {
    if (Option.isNone(instance) || items.length === 0) return Effect.succeed([]);
    return instance.value.sendHookBatch(items).pipe(
      Effect.catch((error) => {
        if (error !== "batch_refused" || items.length < 2)
          return Effect.fail("unavailable" as const);
        const half = Math.ceil(items.length / 2);
        return Effect.all([
          send(instance, items.slice(0, half)),
          send(instance, items.slice(half)),
        ]).pipe(Effect.map(([head, tail]) => [...head, ...tail]));
      }),
    );
  };

  // One page of events: "progress" when the cursor moved, "retry" when ai-memory did not take
  // everything, "idle" when there was nothing to read.
  const step = Effect.gen(function* () {
    const saved = yield* ports.cursor.load;
    if (saved === undefined) {
      yield* ports.cursor.save(yield* ports.events.latest);
      return "progress" as const;
    }
    const events = yield* ports.events.read(saved, pageSize);
    const last = events.at(-1);
    if (!last) return "idle" as const;
    const status = yield* ports.memory.getStatus;
    if (!status.enabled || status.mode === "disabled") {
      yield* ports.cursor.save(last.sequence);
      return "progress" as const;
    }
    const instance = yield* ports.memory.getInstance;
    if (Option.isNone(instance) || !allowsAutoMemory(status, "write", false))
      return "retry" as const;
    const threads = new Map<string, CaptureThread | undefined>();
    const pending: Array<{ readonly sequence: number; readonly item: HookBatchItem }> = [];
    for (const stored of events) {
      const threadId = stored.event.threadId;
      if (!threads.has(threadId)) threads.set(threadId, yield* ports.threads(threadId));
      const thread = threads.get(threadId);
      const item = thread && captureItem(stored, thread);
      if (item) pending.push({ sequence: stored.sequence, item });
    }
    const outcomes = yield* send(
      instance,
      pending.map(({ item }) => item),
    );
    yield* Effect.forEach(pending, ({ item }, index) => {
      const outcome = outcomes[index];
      return outcome?.startsWith("dropped_")
        ? Effect.logWarning("memory.capture-dropped", {
            outcome,
            event: new URLSearchParams(item.url.split("?")[1]).get("event"),
          })
        : Effect.void;
    });
    const blocked = pending.findIndex((_, index) => {
      const outcome = outcomes[index];
      return outcome === undefined || !finished(outcome);
    });
    const through = blocked === -1 ? last.sequence : (pending[blocked]?.sequence ?? 1) - 1;
    if (through > saved) yield* ports.cursor.save(through);
    return blocked === -1 ? ("progress" as const) : ("retry" as const);
  });

  return { step };
}

const Cursor = Schema.fromJsonString(Schema.Struct({ sequence: Schema.Int }));
const decodeCursor = Schema.decodeEffect(Cursor);
const encodeCursor = Schema.encodeSync(Cursor);

// Started with the server; each pass reads the owned-memory status, so it follows the runtime.
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const memory = yield* OwnedMemory;
    const config = yield* ServerConfig.ServerConfig;
    const store = yield* EventStoreV2;
    const projections = yield* ProjectionStoreV2;
    const projects = yield* ProjectStore.make;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = path.join(config.stateDir, "owned-memory-capture.json");
    const unavailable = () => "unavailable" as const;
    const capture = makeCapture({
      memory,
      events: {
        read: (afterSequence, limit) =>
          Stream.runCollect(store.read({ afterSequence, limit })).pipe(
            Effect.mapError(unavailable),
          ),
        latest: store.latestSequence().pipe(Effect.mapError(unavailable)),
      },
      threads: Effect.fnUntraced(function* (threadId) {
        const thread = yield* projections.findThread(threadId as ThreadId);
        if (!thread || thread.deletedAt !== null) return undefined;
        const project = yield* projects.get(thread.projectId as ProjectId);
        return {
          projectId: thread.projectId,
          cwd:
            thread.worktreePath ??
            Option.match(project, { onNone: () => "", onSome: (row) => row.workspaceRoot }),
        };
      }, Effect.mapError(unavailable)),
      cursor: {
        load: fs.readFileString(target).pipe(
          Effect.flatMap((text) => decodeCursor(text)),
          Effect.map(({ sequence }): number | undefined => sequence),
          Effect.catchIf(
            (error) => "reason" in error && error.reason._tag === "NotFound",
            () => Effect.undefined,
          ),
          Effect.mapError(unavailable),
        ),
        save: (sequence) => {
          const temporary = `${target}.tmp`;
          return fs
            .writeFileString(temporary, encodeCursor({ sequence }), { mode: 0o600 })
            .pipe(Effect.andThen(fs.rename(temporary, target)), Effect.mapError(unavailable));
        },
      },
    });
    const loop = Effect.gen(function* () {
      let backoff = 1000;
      for (;;) {
        const result = yield* capture.step.pipe(Effect.orElseSucceed(() => "retry" as const));
        if (result === "progress") {
          backoff = 1000;
          continue;
        }
        if (result === "idle") {
          backoff = 1000;
          yield* Effect.sleep("5 seconds");
          continue;
        }
        yield* Effect.sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000);
      }
    });
    yield* forkParked(loop);
  }),
);
