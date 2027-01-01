import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import type { OrchestrationV2StoredEvent } from "@t3tools/contracts";
import type { HookBatchItem, Instance, OwnedMemoryStatus } from "./OwnedMemory.ts";
import { captureAgent, makeCapture } from "./OwnedMemoryCapture.ts";
import { make as makeFake } from "./OwnedMemoryRuntimeFake.ts";
import { ownedMemoryScope } from "./ownedMemoryScope.ts";

const at = "2026-12-31T10:00:00.000Z";
const base = (threadId: string, driver: string) => ({
  threadId,
  driver,
  providerInstanceId: `${driver}-instance`,
  occurredAt: at,
});
const item = (threadId: string, fields: Record<string, unknown>) => ({
  threadId,
  runId: "run-1",
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  title: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
  ...fields,
});

function turn(threadId: string, driver: string, offset: number) {
  const events: Array<Record<string, unknown>> = [
    {
      ...base(threadId, driver),
      id: `${threadId}-e1`,
      type: "turn-item.updated",
      payload: item(threadId, {
        id: `${threadId}-prompt`,
        type: "user_message",
        status: "completed",
        messageId: `${threadId}-m1`,
        text: "Fix the checkout total",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      }),
    },
    {
      ...base(threadId, driver),
      id: `${threadId}-e2`,
      type: "turn-item.updated",
      payload: item(threadId, {
        id: `${threadId}-cmd`,
        type: "command_execution",
        status: "running",
        input: "vp test run cart.test.ts",
      }),
    },
    {
      ...base(threadId, driver),
      id: `${threadId}-e3`,
      type: "turn-item.updated",
      payload: item(threadId, {
        id: `${threadId}-cmd`,
        type: "command_execution",
        status: "completed",
        input: "vp test run cart.test.ts",
        output: "1 passed",
        exitCode: 0,
      }),
    },
    {
      ...base(threadId, driver),
      id: `${threadId}-e4`,
      type: "turn-item.updated",
      payload: item(threadId, {
        id: `${threadId}-reply`,
        type: "assistant_message",
        status: "completed",
        messageId: `${threadId}-m2`,
        text: "SECRET-REPLY the total is fixed",
        streaming: false,
      }),
    },
    {
      ...base(threadId, driver),
      id: `${threadId}-e5`,
      type: "run.updated",
      payload: { id: "run-1", threadId, status: "completed" },
    },
    {
      ...base(threadId, driver),
      id: `${threadId}-e6`,
      type: "provider-session.detached",
      payload: {},
    },
  ];
  return events.map(
    (event, index) =>
      ({
        sequence: offset + index + 1,
        commandId: null,
        event,
      }) as unknown as OrchestrationV2StoredEvent,
  );
}

const status = (mode: NonNullable<OwnedMemoryStatus["mode"]>): OwnedMemoryStatus => ({
  mode,
  enabled: mode !== "disabled",
  state: mode === "disabled" ? "disabled" : "ready",
  restartCount: 0,
  reason: null,
});

const harness = Effect.fn(function* (input: {
  readonly directory: string;
  readonly events: ReadonlyArray<OrchestrationV2StoredEvent>;
  readonly mode?: NonNullable<OwnedMemoryStatus["mode"]>;
  readonly cursor?: { value: number | undefined };
  readonly latest?: number;
}) {
  const handle = makeFake().start({
    directory: input.directory,
    host: "127.0.0.1",
    token: Redacted.make("fixture"),
    inheritEnvironment: false,
  });
  const fake = yield* Deferred.await(handle.ready);
  const sent: Array<ReadonlyArray<HookBatchItem>> = [];
  const outcomes: Array<ReadonlyArray<string>> = [];
  const instance: Instance = {
    ...fake,
    sendHookBatch: (items) =>
      fake.sendHookBatch(items).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            sent.push(items);
            outcomes.push(result);
          }),
        ),
      ),
  };
  const cursor = input.cursor ?? { value: 0 };
  const capture = makeCapture({
    memory: {
      getStatus: Effect.sync(() => status(input.mode ?? "protected")),
      getInstance: Effect.succeedSome(instance),
    },
    events: {
      read: (after, limit) =>
        Effect.succeed(input.events.filter((e) => e.sequence > after).slice(0, limit)),
      latest: Effect.succeed(input.latest ?? 0),
    },
    threads: (threadId) =>
      Effect.succeed({ projectId: `project-of-${threadId}`, cwd: `/work/${threadId}` }),
    cursor: {
      load: Effect.sync(() => cursor.value),
      save: (sequence) =>
        Effect.sync(() => {
          cursor.value = sequence;
        }),
    },
  });
  const observations = Effect.fn(function* (threadId: string) {
    const value = yield* fake
      .callTool("memory_read_session_observations", {
        ...ownedMemoryScope(`project-of-${threadId}`),
        session_id: threadId,
      })
      .pipe(Effect.option);
    if (Option.isNone(value)) return [];
    const { content } = value.value as { content: [{ text: string }] };
    return (JSON.parse(content[0].text) as { observations: Array<Record<string, unknown>> })
      .observations;
  });
  const drain = Effect.gen(function* () {
    for (let pass = 0; pass < 10; pass++) if ((yield* capture.step) === "idle") return;
  });
  return { capture, sent, outcomes, cursor, observations, drain, handle };
});

const providers = [
  ["claudeAgent", "claude-code"],
  ["codex", "codex"],
  ["cursor", "cursor"],
  ["grok", "grok"],
  ["opencode", "opencode"],
  ["antigravity", "antigravity-cli"],
  ["kiro", "kiro-cli"],
  ["pi", "pi"],
  ["fx", "other"],
  ["acpRegistry", "other"],
  ["custom-driver", "other"],
] as const;

it.effect("#1281/AC-1 stores each provider's prompt and tool events for that project", () =>
  Effect.gen(function* () {
    const events = providers.flatMap(([driver], index) =>
      turn(`thread-${driver}`, driver, index * 10),
    );
    const { observations, drain, sent, cursor } = yield* harness({
      directory: "/fixture/capture-ac-1",
      events,
    });
    yield* drain;
    for (const [driver, agent] of providers) {
      expect(captureAgent(driver)).toBe(agent);
      const stored = yield* observations(`thread-${driver}`);
      expect(stored.map((observation) => observation.source_event)).toEqual([
        "user-prompt-submit",
        "post-tool-use",
        "stop",
        "session-end",
      ]);
      expect(stored[0]?.body).toBe("Fix the checkout total");
      expect(String(stored[1]?.body)).toContain("vp test run cart.test.ts");
    }
    const urls = sent.flat().map((entry) => new URL(entry.url, "http://x.invalid").searchParams);
    expect(urls.every((query) => /^[A-Za-z0-9_-]{1,64}$/.test(query.get("ingest_key") ?? ""))).toBe(
      true,
    );
    expect(urls.find((query) => query.get("agent") === "kiro-cli")?.get("project")).toBe(
      ownedMemoryScope("project-of-thread-kiro").project,
    );
    expect(Math.max(...sent.map((batch) => batch.length))).toBeLessThanOrEqual(64);
    expect(cursor.value).toBe(events.at(-1)?.sequence);
  }),
);

it.effect("#1281/AC-2 a restart mid-stream resends as replayed and stores nothing twice", () =>
  Effect.gen(function* () {
    const events = turn("thread-restart", "codex", 0);
    const directory = "/fixture/capture-ac-2";
    // The cursor was saved before the first pass acknowledged, as a crash would leave it.
    const first = yield* harness({ directory, events, cursor: { value: 0 } });
    yield* first.capture.step;
    first.handle.requestStop();
    const second = yield* harness({ directory, events, cursor: { value: 0 } });
    yield* second.drain;
    expect(second.outcomes.flat()).toEqual(["replayed", "replayed", "replayed", "replayed"]);
    expect(yield* second.observations("thread-restart")).toHaveLength(4);
    expect(second.cursor.value).toBe(events.at(-1)?.sequence);
  }),
);

it.effect("#1281/AC-3 sends no batch while memory is Disabled and skips what it saw", () =>
  Effect.gen(function* () {
    const events = turn("thread-off", "claudeAgent", 0);
    const { sent, drain, cursor } = yield* harness({
      directory: "/fixture/capture-ac-3",
      events,
      mode: "disabled",
    });
    yield* drain;
    expect(sent).toEqual([]);
    expect(cursor.value).toBe(events.at(-1)?.sequence);
  }),
);

const providerEnvironment = () => ({ ...process.env });

it.effect("#1281/AC-4 stores each event once and leaves provider environments alone", () =>
  Effect.gen(function* () {
    const environment = providerEnvironment();
    const events = turn("thread-native", "claudeAgent", 0);
    // The provider reports the same prompt and the same settled command again.
    const repeated = [0, 2, 2]
      .flatMap((position) => events.slice(position, position + 1))
      .map((stored, index) => ({ ...stored, sequence: events.length + index + 1 }));
    const all = [...events, ...repeated];
    const { sent, outcomes, observations, drain } = yield* harness({
      directory: "/fixture/capture-ac-4",
      events: all,
    });
    yield* drain;
    const keys = sent
      .flat()
      .map((entry) => new URL(entry.url, "http://x.invalid").searchParams.get("ingest_key"));
    const stored = keys.filter((_, index) => outcomes.flat()[index] === "stored");
    expect(new Set(stored).size).toBe(stored.length);
    expect(stored).toHaveLength(4);
    expect(outcomes.flat().filter((outcome) => outcome === "replayed")).toHaveLength(3);
    expect(yield* observations("thread-native")).toHaveLength(4);
    expect(JSON.stringify(sent)).not.toContain("CAPTURE_OWNER");
    expect(providerEnvironment()).toEqual(environment);
    expect(Object.keys(environment).filter((key) => key.includes("CAPTURE_OWNER"))).toEqual([]);
  }),
);

it.effect("#1281/AC-5 leaves the reply text out of every item", () =>
  Effect.gen(function* () {
    const { sent, drain } = yield* harness({
      directory: "/fixture/capture-ac-5",
      events: turn("thread-reply", "claudeAgent", 0),
    });
    yield* drain;
    const wire = JSON.stringify(sent);
    expect(wire).not.toContain("SECRET-REPLY");
    expect(wire).not.toContain("capture_assistant");
    expect(wire).not.toContain("last_assistant_message");
  }),
);

it.effect("starts from the newest event when no cursor was saved", () =>
  Effect.gen(function* () {
    const events = turn("thread-old", "codex", 0);
    const { sent, drain, cursor } = yield* harness({
      directory: "/fixture/capture-fresh",
      events,
      cursor: { value: undefined },
      latest: events.at(-1)?.sequence ?? 0,
    });
    yield* drain;
    expect(sent).toEqual([]);
    expect(cursor.value).toBe(events.at(-1)?.sequence);
  }),
);

const typed = { createdBy: "user", creationSource: "web" } as const;

function prompt(threadId: string, sequence: number, origin: Record<string, unknown>) {
  return {
    sequence,
    commandId: null,
    event: {
      ...base(threadId, "claudeAgent"),
      id: `${threadId}-e1`,
      type: "turn-item.updated",
      payload: item(threadId, {
        id: `${threadId}-prompt`,
        type: "user_message",
        status: "completed",
        messageId: `${threadId}-m1`,
        text: `PROMPT-OF-${threadId}`,
        attachments: [],
        ...origin,
      }),
    },
  } as unknown as OrchestrationV2StoredEvent;
}

const otherOrigins = {
  senderThreadId: { ...typed, senderThreadId: "thread-sender" },
  linkedSender: {
    ...typed,
    linkedSender: { environmentId: "env-linked", threadId: "thread-linked", title: "Linked" },
  },
  scheduledTaskId: { ...typed, scheduledTaskId: "task-1" },
  delegatedCompletion: {
    ...typed,
    delegatedCompletion: { parentRunId: "run-0", generation: 1, taskIds: ["node-1"] },
  },
  workflowScript: { ...typed, workflowScript: true },
  agent: { createdBy: "agent", creationSource: "server" },
  mcp: { createdBy: "agent", creationSource: "mcp" },
} as const;

it.effect("#1346/AC-1 #1346/AC-3 leaves out each prompt the person did not type", () =>
  Effect.gen(function* () {
    const origins = Object.entries(otherOrigins);
    const { sent, drain, observations } = yield* harness({
      directory: "/fixture/capture-1346-ac-1",
      events: origins.map(([name, origin], index) => prompt(`thread-${name}`, index + 1, origin)),
    });
    yield* drain;
    const wire = JSON.stringify(sent);
    for (const [name] of origins) {
      expect(wire).not.toContain(`PROMPT-OF-thread-${name}`);
      expect(yield* observations(`thread-${name}`)).toEqual([]);
    }
  }),
);

it.effect("#1346/AC-2 #1346/AC-3 captures the prompt the person typed on web or mobile", () =>
  Effect.gen(function* () {
    const { drain, observations } = yield* harness({
      directory: "/fixture/capture-1346-ac-2",
      events: [
        prompt("thread-web", 1, typed),
        prompt("thread-mobile", 2, { ...typed, creationSource: "mobile" }),
      ],
    });
    yield* drain;
    for (const thread of ["thread-web", "thread-mobile"]) {
      const stored = yield* observations(thread);
      expect(stored.map((observation) => observation.source_event)).toEqual(["user-prompt-submit"]);
      expect(stored[0]?.body).toBe(`PROMPT-OF-${thread}`);
    }
  }),
);
