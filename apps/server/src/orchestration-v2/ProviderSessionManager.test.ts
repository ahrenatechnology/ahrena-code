// oxlint-disable effecttsgo/node-builtin-import -- A real temp folder for the memory judgement, which resolves paths on disk.
import * as NetAddress from "effect/net/NetAddress";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { autoMemoryRequest } from "../ahrena/autoMemory.ts";
import {
  AUTO_ANSWER_GUARD_UNENFORCED,
  AUTO_SPECIALIST_WORK_FAILURE_MESSAGE,
  AUTO_GUARD_REFUSED_KIND,
  AUTO_RESTRICTED_WRITE_REFUSAL,
} from "../ahrena/autoOutcome.ts";
import {
  EnvironmentId,
  DEFAULT_FRAMEWORK_AGENT,
  ATHENA_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  MessageId,
  NodeId,
  EventId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
  ServerSettingsFailure,
  type ThreadToolOverrides,
  type McpServerProjectOverrides,
  missingWorkspaceMessage,
  type ServerSettings as ServerSettingsType,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { HttpServer } from "effect/http";

import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import { ServerConfig } from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as Memory from "../ahrena/OwnedMemory.ts";
import { manageMemory } from "../ahrena/ownedMemoryManagement.ts";
import { memoryLayerScope } from "../ahrena/ownedMemoryScope.ts";
import { makeClaudeMemorySessions } from "../ahrena/claudeMemorySessions.ts";
import {
  gatewayMemoryAccess,
  dispatchMemory,
  ImportedMemory,
  readAutoMemory,
  recordAutoMemory,
} from "../mcp/McpGateway.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  codexViewedIdlePolicy,
  CodexProviderCapabilities,
} from "./Adapters/CodexAdapterSupport.ts";
import { normalizeCodexThreadLoadModelSelection } from "./Adapters/CodexAdapter.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ContextWindowDetailCache from "./ContextWindowDetailCache.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { layerRealGit } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import { PROTECTED_TARGET_GUARD_UNENFORCED } from "./protectedTargetGuard.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const layerTestDatabase = SqlitePersistence.layerMemory;
const layerTestStores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provide(layerTestDatabase),
);
const layerTestEventSink = EventSink.layer.pipe(
  Layer.provide(Layer.mergeAll(layerTestStores, layerTestDatabase)),
);
const layerFailingReleaseEventSink = Layer.effect(
  EventSink.EventSinkV2,
  Effect.gen(function* () {
    const delegate = yield* EventSink.EventSinkV2;
    return EventSink.EventSinkV2.of({
      ...delegate,
      write: (input) =>
        input.events.some(
          (event) =>
            event.type === "provider-session.updated" &&
            (event.payload.status === "stopped" || event.payload.status === "error"),
        )
          ? Effect.fail(new EventSink.EventSinkWriteError({ eventCount: input.events.length }))
          : delegate.write(input),
    });
  }),
).pipe(Layer.provide(layerTestEventSink));

interface FlakyReleaseWrites {
  readonly failing: Ref.Ref<"none" | "session" | "session-and-requests">;
  readonly failures: Queue.Queue<void>;
  readonly pauseRequestWrites?: {
    readonly paused: Deferred.Deferred<void>;
    readonly resume: Deferred.Deferred<void>;
  };
}

const layerFlakyReleaseEventSink = (flaky: FlakyReleaseWrites) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          Effect.gen(function* () {
            const failing = yield* Ref.get(flaky.failing);
            const fails = input.events.some(
              (event) =>
                (failing !== "none" &&
                  event.type === "provider-session.updated" &&
                  (event.payload.status === "stopped" || event.payload.status === "error")) ||
                (failing === "session-and-requests" && event.type === "runtime-request.updated"),
            );
            const pause = flaky.pauseRequestWrites;
            if (
              pause !== undefined &&
              input.events.some((event) => event.type === "runtime-request.updated")
            ) {
              yield* Deferred.succeed(pause.paused, undefined);
              yield* Deferred.await(pause.resume);
            }
            if (!fails) return yield* delegate.write(input);
            yield* Queue.offer(flaky.failures, undefined);
            return yield* Effect.die(new Error("simulated commit failure"));
          }),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const layerPausingAttachEventSink = (pause: {
  readonly armed: Ref.Ref<boolean>;
  readonly paused: Deferred.Deferred<void>;
}) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          Effect.gen(function* () {
            const attach = input.events.some((event) => event.type === "provider-session.attached");
            if (attach && (yield* Ref.getAndSet(pause.armed, false))) {
              yield* Deferred.succeed(pause.paused, undefined);
              return yield* Effect.never;
            }
            return yield* delegate.write(input);
          }),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const layerReleaseRecordedEventSink = (recorded: Deferred.Deferred<void>) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          delegate
            .write(input)
            .pipe(
              Effect.tap(() =>
                input.events.some(
                  (event) =>
                    event.type === "provider-session.updated" &&
                    (event.payload.status === "stopped" || event.payload.status === "error"),
                )
                  ? Deferred.succeed(recorded, undefined)
                  : Effect.void,
              ),
            ),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

// Holds the first stopped/error session write before it persists.
const layerPausingReleaseStatusEventSink = (pause: {
  readonly paused: Deferred.Deferred<void>;
  readonly resume: Deferred.Deferred<void>;
}) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          Effect.gen(function* () {
            const releaseStatus = input.events.some(
              (event) =>
                event.type === "provider-session.updated" &&
                (event.payload.status === "stopped" || event.payload.status === "error"),
            );
            if (releaseStatus && (yield* Deferred.succeed(pause.paused, undefined))) {
              yield* Deferred.await(pause.resume);
            }
            return yield* delegate.write(input);
          }),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const layerBeforeUnchangedWriteEventSink = (
  before: Ref.Ref<Effect.Effect<void>>,
  // One effect runs before each turn-item write, in order.
  beforeTurnItems: Ref.Ref<ReadonlyArray<Effect.Effect<void>>> | undefined,
) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        writeIfProviderThreadUnchanged: (input) =>
          Ref.getAndSet(before, Effect.void).pipe(
            Effect.flatten,
            Effect.andThen(delegate.writeIfProviderThreadUnchanged(input)),
          ),
        writeIfTurnItemUnchanged: (input) =>
          (beforeTurnItems === undefined
            ? Effect.void
            : Ref.modify(beforeTurnItems, ([next, ...rest]) => [next ?? Effect.void, rest]).pipe(
                Effect.flatten,
              )
          ).pipe(Effect.andThen(delegate.writeIfTurnItemUnchanged(input))),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

interface ToolCallSweepGate {
  readonly arrivals: Queue.Queue<ThreadId>;
  readonly gate: Deferred.Deferred<void>;
}

// Holds every released-tool-call sweep at its first read so a test can count concurrent sweeps.
const layerGatedToolCallSweepProjectionStore = (sweeps: ToolCallSweepGate) =>
  Layer.effect(
    ProjectionStore.ProjectionStoreV2,
    Effect.gen(function* () {
      const delegate = yield* ProjectionStore.ProjectionStoreV2;
      return ProjectionStore.ProjectionStoreV2.of({
        ...delegate,
        getThreadRecords: (threadId, fields, filter) =>
          filter?.turnItemTypes?.includes("dynamic_tool") === true &&
          !filter.turnItemTypes.includes("subagent")
            ? Queue.offer(sweeps.arrivals, threadId).pipe(
                Effect.andThen(Deferred.await(sweeps.gate)),
                Effect.andThen(delegate.getThreadRecords(threadId, fields, filter)),
              )
            : delegate.getThreadRecords(threadId, fields, filter),
      });
    }),
  ).pipe(Layer.provide(layerTestStores));

const CodexCapabilities: OrchestrationV2ProviderCapabilities = CodexProviderCapabilities;
const ExclusiveCapabilities: OrchestrationV2ProviderCapabilities = {
  ...CodexCapabilities,
  sessions: {
    ...CodexCapabilities.sessions,
    supportsMultipleProviderThreadsPerSession: false,
  },
};

interface TestProviderRuntimeState {
  readonly openCount: number;
  readonly closeCount: number;
  readonly interruptCount: number;
  readonly resumeCount: number;
  readonly unloadedNativeThreadIds: ReadonlyArray<string>;
  readonly eventQueues: ReadonlyMap<
    string,
    Queue.Queue<ProviderAdapter.ProviderAdapterEvent, Cause.Done>
  >;
}

const emptyState: TestProviderRuntimeState = {
  openCount: 0,
  closeCount: 0,
  interruptCount: 0,
  resumeCount: 0,
  unloadedNativeThreadIds: [],
  eventQueues: new Map(),
};

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_DRIVER = ProviderDriverKind.make("codex");

const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: process.cwd(),
} satisfies ProviderAdapter.ProviderAdapterRuntimePolicy;

// For a provider whose guard is unsupported, which may not run full-access.
const unguardedRuntimePolicy = { ...runtimePolicy, runtimeMode: "approval-required" as const };

function makeProviderSession(input: {
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
}): OrchestrationV2ProviderSession {
  return {
    id: input.providerSessionId,
    driver: CODEX_DRIVER,
    providerInstanceId: modelSelection.instanceId,
    status: "ready",
    cwd: process.cwd(),
    model: "gpt-5.4",
    capabilities: input.capabilities ?? CodexCapabilities,
    createdAt: input.now,
    updatedAt: input.now,
    lastError: null,
  };
}

function makeThreadCreatedEvent(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly now: DateTime.Utc;
  readonly projectId?: ProjectId;
  readonly delegatedBy?: ThreadId;
  readonly toolOverrides?: ThreadToolOverrides;
}) {
  return Effect.gen(function* () {
    const projectId =
      input.projectId ??
      (yield* input.idAllocator.allocate.project({
        fixtureName: "provider-session-manager",
      }));
    const providerThreadId = input.idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId: "native-thread",
    });
    const thread: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId,
      title: "Provider session manager",
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage:
        input.delegatedBy === undefined
          ? { parentThreadId: null, relationshipToParent: null, rootThreadId: input.threadId }
          : {
              parentThreadId: input.delegatedBy,
              relationshipToParent: "subagent",
              rootThreadId: input.delegatedBy,
            },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      ...(input.toolOverrides === undefined ? {} : { toolOverrides: input.toolOverrides }),
    };
    return {
      id: yield* input.idAllocator.allocate.event({ threadId: input.threadId }),
      type: "thread.created" as const,
      threadId: input.threadId,
      occurredAt: input.now,
      payload: thread,
    };
  });
}

function makeProviderThread(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly nativeThreadId?: string;
}): OrchestrationV2ProviderThread {
  const nativeThreadId = input.nativeThreadId ?? "native-thread";
  return {
    id: input.idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId,
    }),
    driver: CODEX_DRIVER,
    providerInstanceId: modelSelection.instanceId,
    providerSessionId: input.providerSessionId,
    appThreadId: input.threadId,
    ownerNodeId: null,
    nativeThreadRef: {
      driver: CODEX_DRIVER,
      nativeId: nativeThreadId,
      strength: "strong",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function unimplemented(detail: string) {
  return Effect.fail(
    new ProviderAdapter.ProviderAdapterProtocolError({
      driver: CODEX_DRIVER,
      detail,
    }),
  );
}

const makeProviderAdapter = Effect.fnUntraced(function* (
  state: Ref.Ref<TestProviderRuntimeState>,
  options: {
    readonly failEventStream?: boolean;
    readonly normalizeThreadLoadModelSelection?: (selection: ModelSelection) => ModelSelection;
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
    readonly extensionStatuses?: OrchestrationV2ProviderSession["extensionStatuses"];
    readonly startupPhase?: string;
    readonly mcpConfigs?: Ref.Ref<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >;
    readonly beforeOpen?: (input: {
      readonly providerSessionId: ProviderSessionId;
      readonly initialProviderItemIdentityVersion?: 2;
    }) => Effect.Effect<void>;
    readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
    readonly hasPendingBackgroundWorkForThread?: Effect.Effect<boolean>;
    readonly backgroundTasksEndWithProcess?: boolean;
    /** Defaults to true; false stands for an adapter, such as Antigravity or Codex, that cannot enforce the answer guard. */
    readonly enforcesAutoAnswerGuard?: boolean;
    readonly carriesFrameworkInstructions?: boolean;
    readonly canResumeAfterRestart?: boolean;
    readonly runtimeIdleTimeoutMs?: number;
    readonly hangSessionScopeClose?: boolean;
    readonly startTurn?: Effect.Effect<void, ProviderAdapter.ProviderAdapterProtocolError>;
    readonly started?: Ref.Ref<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>;
    readonly resumed?: Ref.Ref<ReadonlyArray<ProviderAdapter.ProviderAdapterResumeTurnInput>>;
    readonly compacted?: Ref.Ref<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>;
    readonly prepareCompaction?: ProviderAdapter.ProviderAdapterSessionRuntime["prepareCompaction"];
    readonly interruptTurn?: Effect.Effect<void>;
    readonly beforeUnload?: Effect.Effect<void>;
    readonly unloads?: Queue.Queue<string>;
    readonly archive?: Effect.Effect<void, ProviderAdapter.ProviderAdapterProtocolError>;
    readonly spawnBeforeOpen?: boolean;
    readonly scopeCloseReached?: Deferred.Deferred<void>;
    readonly scopeCloseGate?: Deferred.Deferred<void>;
    readonly eventStreamsEnded?: Queue.Queue<ProviderSessionId>;
    /** Defaults to codex; the MCP capability grant reads the driver. */
    readonly driver?: ProviderDriverKind;
    /** Read live, as the real adapters report it once a turn has loaded the guard. Defaults to enforced. */
    readonly protectedTargetGuard?: { current: "enforced" | "missing" | undefined };
  } = {},
) {
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const countClose = Effect.addFinalizer(() =>
    Ref.update(state, (current) => ({
      ...current,
      closeCount: current.closeCount + 1,
    })).pipe(
      Effect.andThen(
        options.unloads === undefined ? Effect.void : Queue.offer(options.unloads, "close"),
      ),
    ),
  );
  // Register after countClose to wedge teardown before its finalizer, matching a provider stream that never yields.
  // A gate holds only the first scope close; later sessions close normally.
  const hangClose = Effect.addFinalizer(() =>
    (options.scopeCloseReached === undefined
      ? Effect.succeed(true)
      : Deferred.succeed(options.scopeCloseReached, undefined)
    ).pipe(
      Effect.flatMap((first) =>
        options.scopeCloseGate === undefined
          ? Effect.never
          : first
            ? Deferred.await(options.scopeCloseGate)
            : Effect.void,
      ),
    ),
  );
  return ProviderAdapter.ProviderAdapter.of({
    instanceId: ProviderInstanceId.make("codex"),
    driver: options.driver ?? CODEX_DRIVER,
    viewedIdlePolicy: codexViewedIdlePolicy,
    requiresInstallationWhileRunning: true,
    getCapabilities: () => Effect.succeed(options.capabilities ?? CodexCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        if (options.spawnBeforeOpen === true) {
          yield* countClose;
          if (options.hangSessionScopeClose === true) yield* hangClose;
        }
        if (options.mcpConfigs !== undefined && options.spawnBeforeOpen === true) {
          const mcpConfig = yield* mcpSessions.read(input.threadId);
          yield* Ref.update(options.mcpConfigs, (configs) => [...configs, mcpConfig]);
        }
        if (options.beforeOpen !== undefined) {
          yield* options.beforeOpen(input);
        }
        if (options.mcpConfigs !== undefined && options.spawnBeforeOpen !== true) {
          const mcpConfig = yield* mcpSessions.read(input.threadId);
          yield* Ref.update(options.mcpConfigs, (configs) => [...configs, mcpConfig]);
        }
        const now = yield* DateTime.now;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent, Cause.Done>();
        let session: OrchestrationV2ProviderSession = {
          ...makeProviderSession({
            providerSessionId: input.providerSessionId,
            now,
            ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
          }),
          ...(options.extensionStatuses === undefined
            ? {}
            : { extensionStatuses: options.extensionStatuses }),
          ...(options.startupPhase === undefined ? {} : { startupPhase: options.startupPhase }),
        };
        yield* Ref.update(state, (current) => {
          const eventQueues = new Map(current.eventQueues);
          eventQueues.set(String(input.providerSessionId), events);
          return {
            ...current,
            openCount: current.openCount + 1,
            eventQueues,
          };
        });
        if (options.spawnBeforeOpen !== true) {
          yield* countClose;
          if (options.hangSessionScopeClose === true) yield* hangClose;
        }

        const archivedNativeThreadIds = new Set<string | null | undefined>();
        return {
          instanceId: ProviderInstanceId.make("codex"),
          driver: options.driver ?? CODEX_DRIVER,
          providerSessionId: input.providerSessionId,
          ...(options.normalizeThreadLoadModelSelection === undefined
            ? {}
            : { normalizeThreadLoadModelSelection: options.normalizeThreadLoadModelSelection }),
          get providerSession() {
            return session;
          },
          events: options.failEventStream
            ? Stream.fail(
                new ProviderAdapter.ProviderAdapterEventStreamError({
                  driver: CODEX_DRIVER,
                  providerSessionId: input.providerSessionId,
                  cause: "process exited",
                }),
              )
            : Stream.fromQueue(events).pipe(
                Stream.tap((event) =>
                  Effect.sync(() => {
                    if (event.type === "provider_session.updated") session = event.providerSession;
                  }),
                ),
                Stream.ensuring(
                  options.eventStreamsEnded === undefined
                    ? Effect.void
                    : Queue.offer(options.eventStreamsEnded, input.providerSessionId),
                ),
              ),
          ...(options.backgroundTasksEndWithProcess === false
            ? {}
            : { backgroundTasksEndWithProcess: true as const }),
          ...(options.enforcesAutoAnswerGuard === false
            ? {}
            : { enforcesAutoAnswerGuard: true as const }),
          get protectedTargetGuard() {
            return options.protectedTargetGuard === undefined
              ? ("enforced" as const)
              : options.protectedTargetGuard.current;
          },
          ...(options.carriesFrameworkInstructions === true
            ? { carriesFrameworkInstructions: true as const }
            : {}),
          ...(options.canResumeAfterRestart === undefined
            ? {}
            : { canResumeAfterRestart: options.canResumeAfterRestart }),
          ...(options.runtimeIdleTimeoutMs === undefined
            ? {}
            : { idleTimeoutMs: options.runtimeIdleTimeoutMs }),
          ...(options.hasPendingBackgroundWork === undefined
            ? {}
            : { hasPendingBackgroundWork: options.hasPendingBackgroundWork }),
          ...(options.hasPendingBackgroundWorkForThread === undefined
            ? {}
            : {
                hasPendingBackgroundWorkForThread: () => options.hasPendingBackgroundWorkForThread!,
              }),
          ensureThread: () => unimplemented("ensureThread unused in test"),
          resumeThread: (threadInput) =>
            Ref.update(state, (current) => ({
              ...current,
              resumeCount: current.resumeCount + 1,
            })).pipe(
              Effect.tap(() =>
                Effect.sync(() =>
                  archivedNativeThreadIds.delete(
                    threadInput.providerThread.nativeThreadRef?.nativeId,
                  ),
                ),
              ),
              Effect.as(threadInput.providerThread),
            ),
          startTurn: (turnInput) =>
            (options.started === undefined
              ? Effect.void
              : Ref.update(options.started, (inputs) => [...inputs, turnInput])
            ).pipe(Effect.andThen(options.startTurn ?? Effect.void)),
          resumeTurn: (resumeInput) =>
            (options.resumed === undefined
              ? Effect.void
              : Ref.update(options.resumed, (inputs) => [...inputs, resumeInput])
            ).pipe(Effect.andThen(options.startTurn ?? Effect.void)),
          compactThread: (compactInput) =>
            (options.compacted === undefined
              ? Effect.void
              : Ref.update(options.compacted, (inputs) => [...inputs, compactInput])
            ).pipe(Effect.andThen(options.startTurn ?? Effect.void)),
          ...(options.prepareCompaction === undefined
            ? {}
            : {
                prepareCompaction: options.prepareCompaction,
                applyPreparedCompaction: () => Effect.succeed(null),
                discardPreparedCompaction: () => Effect.void,
              }),
          steerTurn: () => Effect.void,
          interruptTurn: () =>
            Ref.update(state, (current) => ({
              ...current,
              interruptCount: current.interruptCount + 1,
            })).pipe(Effect.andThen(options.interruptTurn ?? Effect.void)),
          unloadThread: ({ providerThread, archive }) =>
            (options.beforeUnload ?? Effect.void).pipe(
              Effect.andThen(
                Ref.update(state, (current) => ({
                  ...current,
                  unloadedNativeThreadIds: [
                    ...current.unloadedNativeThreadIds,
                    providerThread.nativeThreadRef?.nativeId ?? "",
                  ],
                })),
              ),
              Effect.andThen(
                options.unloads === undefined
                  ? Effect.void
                  : Queue.offer(
                      options.unloads,
                      `${archive === true ? "archive" : "unload"}:${providerThread.nativeThreadRef?.nativeId}`,
                    ),
              ),
              Effect.andThen(archive === true ? (options.archive ?? Effect.void) : Effect.void),
              Effect.tap(() =>
                Effect.sync(() => {
                  if (archive === true) {
                    archivedNativeThreadIds.add(providerThread.nativeThreadRef?.nativeId);
                  }
                }),
              ),
            ),
          isThreadArchived: (providerThread) =>
            archivedNativeThreadIds.has(providerThread.nativeThreadRef?.nativeId),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => unimplemented("readThreadSnapshot unused in test"),
          rollbackThread: () => unimplemented("rollbackThread unused in test"),
          // Like Codex, forking an archived source unarchives it.
          forkThread: ({ sourceProviderThread, targetThreadId }) =>
            Effect.sync(() => {
              archivedNativeThreadIds.delete(sourceProviderThread.nativeThreadRef?.nativeId);
              return {
                ...sourceProviderThread,
                appThreadId: targetThreadId,
                nativeThreadRef: null,
              };
            }),
        } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
      }),
  });
});

function layerTest(input: {
  readonly state: Ref.Ref<TestProviderRuntimeState>;
  readonly idleTimeoutMs?: number;
  readonly maxIdlePinMs?: number;
  readonly failEventStream?: boolean;
  readonly autoEvidenceReadFailure?: Ref.Ref<boolean>;
  readonly normalizeThreadLoadModelSelection?: (selection: ModelSelection) => ModelSelection;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
  readonly extensionStatuses?: OrchestrationV2ProviderSession["extensionStatuses"];
  readonly startupPhase?: string;
  readonly mcpConfigs?: Ref.Ref<
    ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
  >;
  readonly beforeOpen?: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly initialProviderItemIdentityVersion?: 2;
    readonly contextWindowDetails?: ProviderAdapter.ProviderAdapterContextWindowDetailSink;
  }) => Effect.Effect<void>;
  readonly failReleaseEventWrites?: boolean;
  readonly flakyReleaseWrites?: FlakyReleaseWrites;
  readonly pauseAttachWrite?: Parameters<typeof layerPausingAttachEventSink>[0];
  readonly beforeUnchangedWrite?: Ref.Ref<Effect.Effect<void>>;
  readonly beforeTurnItemsWrite?: Ref.Ref<ReadonlyArray<Effect.Effect<void>>>;
  readonly pauseResolve?: {
    readonly armed: Ref.Ref<boolean>;
    readonly paused: Deferred.Deferred<void>;
  };
  readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
  readonly hasPendingBackgroundWorkForThread?: Effect.Effect<boolean>;
  readonly backgroundTasksEndWithProcess?: boolean;
  readonly enforcesAutoAnswerGuard?: boolean;
  readonly carriesFrameworkInstructions?: boolean;
  readonly canResumeAfterRestart?: boolean;
  readonly runtimeIdleTimeoutMs?: number;
  readonly hangSessionScopeClose?: boolean;
  readonly startTurn?: Effect.Effect<void, ProviderAdapter.ProviderAdapterProtocolError>;
  readonly started?: Ref.Ref<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>;
  readonly resumed?: Ref.Ref<ReadonlyArray<ProviderAdapter.ProviderAdapterResumeTurnInput>>;
  readonly compacted?: Ref.Ref<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>;
  readonly prepareCompaction?: ProviderAdapter.ProviderAdapterSessionRuntime["prepareCompaction"];
  readonly interruptTurn?: Effect.Effect<void>;
  readonly beforeUnload?: Effect.Effect<void>;
  readonly unloads?: Queue.Queue<string>;
  readonly archive?: Effect.Effect<void, ProviderAdapter.ProviderAdapterProtocolError>;
  readonly spawnBeforeOpen?: boolean;
  readonly scopeCloseReached?: Deferred.Deferred<void>;
  readonly scopeCloseGate?: Deferred.Deferred<void>;
  readonly eventStreamsEnded?: Queue.Queue<ProviderSessionId>;
  readonly retired?: Deferred.Deferred<void>;
  readonly superseded?: Deferred.Deferred<void>;
  readonly releaseRecorded?: Deferred.Deferred<void>;
  readonly pauseReleaseStatusWrite?: {
    readonly paused: Deferred.Deferred<void>;
    readonly resume: Deferred.Deferred<void>;
  };
  readonly serverSettingsLayer?: ReturnType<typeof ServerSettings.layerTest>;
  readonly contextWindowDetailCacheLayer?: typeof ContextWindowDetailCache.layer;
  readonly installationGateLayer?: Layer.Layer<ProviderInstallationGate.ProviderInstallationGate>;
  readonly portDiscoveryLayer?: Layer.Layer<PortScanner.PortDiscovery>;
  readonly environmentIdentityLayer?: Layer.Layer<ServerEnvironment.ServerEnvironmentIdentity>;
  /** Gives the manager and the test the store's database, where links are kept. */
  readonly exposeDatabase?: boolean;
  readonly commandOutputLayer?: Layer.Layer<CommandOutputHub.CommandOutputHub>;
  readonly toolCallSweepGate?: ToolCallSweepGate;
  /** Every provider event the manager ingests fails to publish. */
  readonly ingestFails?: boolean;
  readonly driver?: ProviderDriverKind;
  readonly protectedTargetGuard?: { current: "enforced" | "missing" | undefined };
}) {
  const layerConfiguredEventSink =
    input.flakyReleaseWrites !== undefined
      ? layerFlakyReleaseEventSink(input.flakyReleaseWrites)
      : input.pauseAttachWrite !== undefined
        ? layerPausingAttachEventSink(input.pauseAttachWrite)
        : input.beforeUnchangedWrite !== undefined
          ? layerBeforeUnchangedWriteEventSink(
              input.beforeUnchangedWrite,
              input.beforeTurnItemsWrite,
            )
          : input.failReleaseEventWrites
            ? layerFailingReleaseEventSink
            : input.releaseRecorded !== undefined
              ? layerReleaseRecordedEventSink(input.releaseRecorded)
              : input.pauseReleaseStatusWrite !== undefined
                ? layerPausingReleaseStatusEventSink(input.pauseReleaseStatusWrite)
                : layerTestEventSink;
  const layerRegistry = Layer.unwrap(
    makeProviderAdapter(input.state, {
      failEventStream: input.failEventStream ?? false,
      ...(input.normalizeThreadLoadModelSelection === undefined
        ? {}
        : { normalizeThreadLoadModelSelection: input.normalizeThreadLoadModelSelection }),
      ...(input.capabilities === undefined ? {} : { capabilities: input.capabilities }),
      ...(input.extensionStatuses === undefined
        ? {}
        : { extensionStatuses: input.extensionStatuses }),
      ...(input.startupPhase === undefined ? {} : { startupPhase: input.startupPhase }),
      ...(input.mcpConfigs === undefined ? {} : { mcpConfigs: input.mcpConfigs }),
      ...(input.beforeOpen === undefined ? {} : { beforeOpen: input.beforeOpen }),
      ...(input.hasPendingBackgroundWork === undefined
        ? {}
        : { hasPendingBackgroundWork: input.hasPendingBackgroundWork }),
      ...(input.hasPendingBackgroundWorkForThread === undefined
        ? {}
        : { hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread }),
      ...(input.backgroundTasksEndWithProcess === undefined
        ? {}
        : { backgroundTasksEndWithProcess: input.backgroundTasksEndWithProcess }),
      ...(input.enforcesAutoAnswerGuard === undefined
        ? {}
        : { enforcesAutoAnswerGuard: input.enforcesAutoAnswerGuard }),
      ...(input.carriesFrameworkInstructions === undefined
        ? {}
        : { carriesFrameworkInstructions: input.carriesFrameworkInstructions }),
      ...(input.canResumeAfterRestart === undefined
        ? {}
        : { canResumeAfterRestart: input.canResumeAfterRestart }),
      ...(input.runtimeIdleTimeoutMs === undefined
        ? {}
        : { runtimeIdleTimeoutMs: input.runtimeIdleTimeoutMs }),
      ...(input.hangSessionScopeClose === undefined
        ? {}
        : { hangSessionScopeClose: input.hangSessionScopeClose }),
      ...(input.startTurn === undefined ? {} : { startTurn: input.startTurn }),
      ...(input.started === undefined ? {} : { started: input.started }),
      ...(input.resumed === undefined ? {} : { resumed: input.resumed }),
      ...(input.compacted === undefined ? {} : { compacted: input.compacted }),
      ...(input.prepareCompaction === undefined
        ? {}
        : { prepareCompaction: input.prepareCompaction }),
      ...(input.interruptTurn === undefined ? {} : { interruptTurn: input.interruptTurn }),
      ...(input.beforeUnload === undefined ? {} : { beforeUnload: input.beforeUnload }),
      ...(input.unloads === undefined ? {} : { unloads: input.unloads }),
      ...(input.archive === undefined ? {} : { archive: input.archive }),
      ...(input.spawnBeforeOpen === undefined ? {} : { spawnBeforeOpen: input.spawnBeforeOpen }),
      ...(input.scopeCloseReached === undefined
        ? {}
        : { scopeCloseReached: input.scopeCloseReached }),
      ...(input.scopeCloseGate === undefined ? {} : { scopeCloseGate: input.scopeCloseGate }),
      ...(input.eventStreamsEnded === undefined
        ? {}
        : { eventStreamsEnded: input.eventStreamsEnded }),
      ...(input.driver === undefined ? {} : { driver: input.driver }),
      ...(input.protectedTargetGuard === undefined
        ? {}
        : { protectedTargetGuard: input.protectedTargetGuard }),
    }).pipe(
      Effect.map((adapter) =>
        ProviderAdapterRegistry.layerSingle({
          ...adapter,
          ...(input.retired && { retired: Deferred.await(input.retired) }),
          ...(input.superseded && { superseded: Deferred.await(input.superseded) }),
        }),
      ),
    ),
  );
  const layerConfiguredMcpRegistry =
    input.pauseResolve === undefined
      ? layerTestMcpRegistry
      : layerPausingMcpRegistry(input.pauseResolve);
  const autoEvidenceReadFailure = input.autoEvidenceReadFailure;
  const layerManagerStores =
    autoEvidenceReadFailure === undefined
      ? layerTestStores
      : Layer.merge(
          layerTestStores,
          Layer.effect(
            ProjectionStore.ProjectionStoreV2,
            Effect.gen(function* () {
              const store = yield* ProjectionStore.ProjectionStoreV2;
              return {
                ...store,
                getThreadRecords: (...args: Parameters<typeof store.getThreadRecords>) =>
                  Ref.get(autoEvidenceReadFailure).pipe(
                    Effect.flatMap((fail) =>
                      fail
                        ? Effect.fail(
                            new ProjectionStore.ProjectionStoreReadError({ threadId: args[0] }),
                          )
                        : store.getThreadRecords(...args),
                    ),
                  ),
              };
            }),
          ).pipe(Layer.provide(layerTestStores)),
        );
  const layerProjectMetadata = ProjectEnrichmentService.layer.pipe(
    Layer.provide(RepositoryIdentityResolver.layer),
    Layer.provide(ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer))),
    Layer.provideMerge(WorkspacePaths.layer),
  );
  const layerTestProjectService = RuntimeLayer.layerProjectService.pipe(
    Layer.provide(layerProjectMetadata),
    Layer.provide(layerRealGit),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(ProjectStore.layer),
    Layer.provide(layerTestDatabase),
  );
  const failingIngest = (providerSessionId: ProviderSessionId) =>
    Effect.fail(
      new ProviderEventIngestor.ProviderEventPublishError({
        providerSessionId,
        eventCount: 1,
        cause: "database is locked token=ingest-secret",
      }),
    );
  const layerProviderEventIngestorTest = (
    input.ingestFails === true
      ? Layer.succeed(
          ProviderEventIngestor.ProviderEventIngestorV2,
          ProviderEventIngestor.ProviderEventIngestorV2.of({
            normalize: (ingest) => failingIngest(ingest.providerSessionId),
            ingestNormalized: (ingest) => failingIngest(ingest.providerSessionId),
          }),
        )
      : ProviderEventIngestor.layer
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ProviderInstanceRegistry.layerEmpty,
        layerConfiguredEventSink,
        IdAllocator.layer,
        layerTestStores,
        ThreadCommandExecutor.layer,
      ).pipe(Layer.provideMerge(layerRealGit)),
    ),
  );
  const layerCommandOutputHub =
    input.commandOutputLayer ??
    CommandOutputHub.layer.pipe(
      Layer.provide(Layer.merge(layerConfiguredEventSink, layerTestStores)),
    );
  return Layer.mergeAll(
    layerTestStores,
    layerConfiguredEventSink,
    ...(input.contextWindowDetailCacheLayer === undefined
      ? []
      : [input.contextWindowDetailCacheLayer]),
    layerTestProjectService,
    EffectOutbox.layer.pipe(Layer.provide(layerTestDatabase)),
    IdAllocator.layer,
    layerConfiguredMcpRegistry,
    McpProviderSessions.layer,
    ThreadCommandExecutor.layer,
    ...(input.exposeDatabase === true ? [layerTestDatabase] : []),
    ProviderSessionManager.layerWithOptions({
      ...(input.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: input.idleTimeoutMs }),
      ...(input.maxIdlePinMs === undefined ? {} : { maxIdlePinMs: input.maxIdlePinMs }),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerRegistry.pipe(Layer.provideMerge(McpProviderSessions.layer)),
          layerCommandOutputHub,
          layerConfiguredEventSink,
          IdAllocator.layer,
          layerProviderEventIngestorTest,
          layerConfiguredMcpRegistry,
          layerManagerStores,
          input.installationGateLayer ?? ProviderInstallationGate.layer,
          ThreadCommandExecutor.layer,
          ...(input.serverSettingsLayer === undefined ? [] : [input.serverSettingsLayer]),
          ...(input.contextWindowDetailCacheLayer === undefined
            ? []
            : [input.contextWindowDetailCacheLayer]),
          layerTestProjectService,
          ...(input.portDiscoveryLayer === undefined ? [] : [input.portDiscoveryLayer]),
          ...(input.environmentIdentityLayer === undefined ? [] : [input.environmentIdentityLayer]),
          ...(input.exposeDatabase === true ? [layerTestDatabase] : []),
          ...(input.toolCallSweepGate === undefined
            ? []
            : [layerGatedToolCallSweepProjectionStore(input.toolCallSweepGate)]),
        ),
      ),
    ),
  ).pipe(
    Layer.provideMerge(ThreadViewers.layer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

const fakeHttpServer = HttpServer.HttpServer.of({
  address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
  serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
});

const fakeEnvironment = ServerEnvironment.ServerEnvironment.of({
  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-provider-session-manager")),
  getDescriptor: Effect.die("unused"),
});

const LOCAL_TARGET = { target: { environmentId: "environment-provider-session-manager" } };

const LINKED_TARGET = { target: { environmentId: "environment-linked" } };

const linkEnvironment = (environmentId: string, expiresAt: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO peer_environment_links (
        environment_id, secret_name, label, urls_json, access, linked_at, expires_at, fenced
      ) VALUES (
        ${environmentId}, ${environmentId}, ${environmentId}, ${"[]"}, ${"full-access"},
        ${"1960-01-01T00:00:00.000Z"}, ${expiresAt}, 1
      )
    `;
  });

const layerTestMcpRegistry = Layer.effect(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.__testing.make(),
).pipe(
  Layer.provide(Layer.succeed(HttpServer.HttpServer, fakeHttpServer)),
  Layer.provide(Layer.succeed(ServerEnvironment.ServerEnvironment, fakeEnvironment)),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerPausingMcpRegistry = (pause: {
  readonly armed: Ref.Ref<boolean>;
  readonly paused: Deferred.Deferred<void>;
}) =>
  Layer.effect(
    McpSessionRegistry.McpSessionRegistry,
    Effect.gen(function* () {
      const delegate = yield* McpSessionRegistry.McpSessionRegistry;
      return McpSessionRegistry.McpSessionRegistry.of({
        ...delegate,
        resolve: (rawToken) =>
          Ref.getAndSet(pause.armed, false).pipe(
            Effect.flatMap((armed) =>
              armed
                ? Deferred.succeed(pause.paused, undefined).pipe(Effect.andThen(Effect.never))
                : delegate.resolve(rawToken),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(layerTestMcpRegistry));

const seedBrowserAccessProject = (projectId: ProjectId) =>
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const at = "2026-01-01T00:00:00.000Z";
    yield* projects.apply({
      aggregateKind: "project",
      aggregateId: projectId,
      sequence: 1,
      occurredAt: at,
      eventId: EventId.make(`project:${projectId}`),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "Browser access project",
        workspaceRoot: process.cwd(),
        defaultModelSelection: null,
        scripts: [],
        createdAt: at,
        updatedAt: at,
      },
    });
  });

// Settings reads fail after the first `readsBeforeFailure`, as when the secret store can't be read.
const unreadableSettings =
  (readsBeforeFailure: number) => (layer: ReturnType<typeof ServerSettings.layerTest>) =>
    Layer.effect(
      ServerSettings.ServerSettingsService,
      Effect.gen(function* () {
        const service = yield* ServerSettings.ServerSettingsService;
        let reads = 0;
        return ServerSettings.ServerSettingsService.of({
          ...service,
          getSettings: Effect.suspend(() =>
            reads++ < readsBeforeFailure
              ? service.getSettings
              : Effect.fail(
                  new ServerSettingsFailure({
                    settingsPath: "settings.json",
                    operation: "read-secret",
                  }),
                ),
          ),
        });
      }),
    ).pipe(Layer.provide(layer));

function runBrowserAccessScenario(input: {
  readonly enableAgentBrowserAccess: boolean;
  readonly projectOverride: boolean;
  readonly deviceOverride?: boolean;
  readonly enableAgentDeviceAccess?: boolean;
  readonly enableDeviceSupport?: boolean;
  readonly createThread?: boolean;
  readonly projectExists?: boolean;
  readonly delegatedBy?: ThreadId;
  readonly toolOverrides?: ThreadToolOverrides;
  readonly settingsUnreadable?: boolean;
  readonly settingsReadsBeforeFailure?: number;
  readonly mcpServers?: ServerSettingsType["mcpServers"];
  readonly projectMcpServers?: McpServerProjectOverrides;
  readonly disabledAgentMcpServers?: ReadonlyArray<string>;
}) {
  return Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const projectId = ProjectId.make("project-provider-session-manager-browser-access");
    const threadId = ThreadId.make("thread-provider-session-manager-browser-access");

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      if (input.projectExists !== false) {
        yield* seedBrowserAccessProject(projectId);
      }
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      if (input.createThread !== false) {
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({
              idAllocator,
              threadId,
              now,
              projectId,
              ...(input.delegatedBy === undefined ? {} : { delegatedBy: input.delegatedBy }),
              ...(input.toolOverrides === undefined ? {} : { toolOverrides: input.toolOverrides }),
            }),
          ],
        });
      }
      yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.ignore);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          serverSettingsLayer: (input.settingsUnreadable === true ||
            input.settingsReadsBeforeFailure !== undefined
            ? unreadableSettings(input.settingsReadsBeforeFailure ?? 0)
            : (layer: ReturnType<typeof ServerSettings.layerTest>) => layer)(
            ServerSettings.layerTest({
              enableAgentBrowserAccess: input.enableAgentBrowserAccess,
              ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
              ...(input.disabledAgentMcpServers === undefined
                ? {}
                : { disabledAgentMcpServers: input.disabledAgentMcpServers }),
              ...(input.enableAgentDeviceAccess === undefined
                ? {}
                : { enableAgentDeviceAccess: input.enableAgentDeviceAccess }),
              ...(input.enableDeviceSupport === undefined
                ? {}
                : { enableDeviceSupport: input.enableDeviceSupport }),
              projectSettingsOverrides: {
                [projectId]: {
                  enableAgentBrowserAccess: input.projectOverride,
                  ...(input.deviceOverride === undefined
                    ? {}
                    : { enableAgentDeviceAccess: input.deviceOverride }),
                  ...(input.projectMcpServers === undefined
                    ? {}
                    : { mcpServers: input.projectMcpServers }),
                },
              },
            }),
          ),
        }),
      ),
    );

    return (yield* Ref.get(mcpConfigs))[0];
  });
}

it.effect("ProviderSessionManagerV2 opens independent sessions concurrently", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const openStartedCount = yield* Ref.make(0);
    const firstOpenStarted = yield* Deferred.make<void>();
    const secondOpenStarted = yield* Deferred.make<void>();
    const releaseOpens = yield* Deferred.make<void>();
    const beforeOpen = () =>
      Effect.gen(function* () {
        const openNumber = yield* Ref.modify(openStartedCount, (count) => [count + 1, count + 1]);
        yield* Deferred.succeed(openNumber === 1 ? firstOpenStarted : secondOpenStarted, undefined);
        yield* Deferred.await(releaseOpens);
      });

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-concurrent-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-concurrent-b");
      const firstProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      const secondProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: secondThreadId,
      });

      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      const firstFiber = yield* manager
        .open({
          threadId: firstThreadId,
          providerSessionId: firstProviderSessionId,
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(firstOpenStarted);
      const secondFiber = yield* manager
        .open({
          threadId: secondThreadId,
          providerSessionId: secondProviderSessionId,
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkScoped);

      yield* Deferred.await(secondOpenStarted);
      assert.equal(yield* Ref.get(openStartedCount), 2);
      yield* Deferred.succeed(releaseOpens, undefined);
      const [firstRuntime, secondRuntime] = yield* Effect.all([
        Fiber.join(firstFiber),
        Fiber.join(secondFiber),
      ]);
      assert.notStrictEqual(firstRuntime, secondRuntime);
      assert.equal((yield* Ref.get(state)).openCount, 2);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen,
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 closes every live session for a provider instance", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-logout-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-logout-b");
      const firstProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      const secondProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: secondThreadId,
      });

      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      yield* manager.open({
        threadId: firstThreadId,
        providerSessionId: firstProviderSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.open({
        threadId: secondThreadId,
        providerSessionId: secondProviderSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* manager.closeInstance(modelSelection.instanceId);

      assert.isTrue(Option.isNone(yield* manager.get(firstProviderSessionId)));
      assert.isTrue(Option.isNone(yield* manager.get(secondProviderSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 2);
      // Like Codex and Claude, the fake adapter never ends its event queue; release must still stop the pump.
      const ended = [yield* Queue.take(eventStreamsEnded), yield* Queue.take(eventStreamsEnded)];
      assert.sameMembers(ended, [firstProviderSessionId, secondProviderSessionId]);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          eventStreamsEnded,
        }),
      ),
    );
  }),
);

it.effect("an update waits for a busy shared runtime to close before replacing its tools", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const backgroundWork = yield* Ref.make(false);
    const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-update");
      const providerSessionId = idAllocator.derive.providerSession({
        providerInstanceId: modelSelection.instanceId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const input = { threadId, providerSessionId, modelSelection, runtimePolicy };
      const runtime = yield* manager.open(input);
      const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
      yield* runtime.resumeThread({ providerThread });
      const updated = yield* Deferred.make<number>();
      const update = yield* manager.holdForTurnStart(
        {
          providerSessionId,
          providerThreadId: providerThread.id,
          runOrdinal: 1,
        },
        Effect.gen(function* () {
          const fiber = yield* gate
            .update(
              [modelSelection.instanceId],
              Effect.gen(function* () {
                yield* Deferred.succeed(updated, (yield* Ref.get(state)).closeCount);
              }),
            )
            .pipe(Effect.forkScoped({ startImmediately: true }));
          assert.isFalse(yield* Deferred.isDone(updated));
          assert.isTrue(yield* manager.isLive(providerSessionId));
          return fiber;
        }),
      );
      yield* Fiber.join(update);
      assert.equal(yield* Deferred.await(updated), 1);
      const replacement = yield* manager.open(input);
      assert.notStrictEqual(replacement, runtime);
      yield* replacement.resumeThread({ providerThread });
      assert.equal((yield* Ref.get(state)).resumeCount, 2);
      assert.equal((yield* Ref.get(state)).openCount, 2);

      // A timer that found background work must still wake for a later update.
      yield* Ref.set(backgroundWork, true);
      yield* TestClock.adjust("1 minute");
      assert.isTrue(yield* manager.isLive(providerSessionId));
      yield* Ref.set(backgroundWork, false);
      yield* gate.update([modelSelection.instanceId], Effect.void);
      assert.equal((yield* Ref.get(state)).closeCount, 2);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          hasPendingBackgroundWork: Ref.get(backgroundWork),
          installationGateLayer: Layer.succeed(
            ProviderInstallationGate.ProviderInstallationGate,
            gate,
          ),
        }),
      ),
    );
  }).pipe(Effect.provide(ProviderInstallationGate.layer)),
);

it.effect(
  "an update waiting on background work closes a viewed runtime at the next idle check",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const backgroundWork = yield* Ref.make(true);
      const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-update-after-background-work");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* (yield* ThreadViewers.ThreadViewers).view(threadId);
        yield* runtime.resumeThread({
          providerThread: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
        });
        const updated = yield* Deferred.make<void>();
        yield* gate
          .update([modelSelection.instanceId], Deferred.succeed(updated, undefined))
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* TestClock.adjust("1 second");
        assert.isTrue(yield* manager.isLive(providerSessionId));

        // Work that ends without a provider event leaves the next idle check to notice.
        yield* Ref.set(backgroundWork, false);
        yield* TestClock.adjust("2 minutes");
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.isTrue(yield* Deferred.isDone(updated));
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            hasPendingBackgroundWork: Ref.get(backgroundWork),
            installationGateLayer: Layer.succeed(
              ProviderInstallationGate.ProviderInstallationGate,
              gate,
            ),
          }),
        ),
      );
    }).pipe(Effect.provide(ProviderInstallationGate.layer)),
);

it.effect("ProviderSessionManagerV2 releases sessions when their provider instance retires", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
    const retired = yield* Deferred.make<void>();
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-retired");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      assert.isTrue(yield* manager.isLive(providerSessionId));

      yield* Deferred.succeed(retired, undefined);

      assert.equal(yield* Queue.take(eventStreamsEnded), providerSessionId);
      assert.isFalse(yield* manager.isLive(providerSessionId));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, eventStreamsEnded, retired })),
    );
  }),
);

it.effect.each([false, true])(
  "a superseded adapter's session finishes its turn, then the next turn reopens (dev server listening: %s)",
  (listening) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const superseded = yield* Deferred.make<void>();
      const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-superseded");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const input = { threadId, providerSessionId, modelSelection, runtimePolicy };
        const runtime = yield* manager.open(input);
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });
        yield* runtime.resumeThread({ providerThread });
        yield* manager.holdForTurnStart(
          { providerSessionId, providerThreadId: providerThread.id, runOrdinal: 1 },
          Effect.gen(function* () {
            yield* Deferred.succeed(superseded, undefined);
            assert.isTrue(yield* manager.isLive(providerSessionId));
          }),
        );
        if (!listening) {
          assert.equal(yield* Queue.take(eventStreamsEnded), providerSessionId);
          assert.isFalse(yield* manager.isLive(providerSessionId));
        }
        // A listening dev server pins the session, but the next turn still opens on the new catalog.
        assert.notStrictEqual(yield* manager.open(input), runtime);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            eventStreamsEnded,
            superseded,
            ...(listening && {
              portDiscoveryLayer: PortScanner.layerTestWith({
                hasAgentServerForThreads: () => Effect.succeed(true),
              }),
            }),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 opens a duplicate session only once", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const openStartedCount = yield* Ref.make(0);
    const firstOpenStarted = yield* Deferred.make<void>();
    const releaseOpen = yield* Deferred.make<void>();
    const beforeOpen = () =>
      Ref.updateAndGet(openStartedCount, (count) => count + 1).pipe(
        Effect.tap(() => Deferred.succeed(firstOpenStarted, undefined)),
        Effect.andThen(Deferred.await(releaseOpen)),
      );

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-single-flight");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const open = manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const firstFiber = yield* open.pipe(Effect.forkScoped);
      yield* Deferred.await(firstOpenStarted);
      const secondFiber = yield* open.pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(openStartedCount), 1);

      yield* Deferred.succeed(releaseOpen, undefined);
      const [firstRuntime, secondRuntime] = yield* Effect.all([
        Fiber.join(firstFiber),
        Fiber.join(secondFiber),
      ]);
      assert.strictEqual(firstRuntime, secondRuntime);
      assert.equal((yield* Ref.get(state)).openCount, 1);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen,
        }),
      ),
    );
  }),
);

it.effect(
  "#329/AC-1: hands the adapter a sink whose details outlive the session that kept them",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const sinks: Array<ProviderAdapter.ProviderAdapterContextWindowDetailSink | undefined> = [];
      const detail = {
        category: "memory_files" as const,
        items: [{ label: "CLAUDE.md", tokens: 1200 }],
      };
      const providerThreadId = ProviderThreadId.make("provider-thread:kept-after-close");

      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const cache = yield* ContextWindowDetailCache.ContextWindowDetailCache;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-kept-detail");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        const sink = sinks[0];
        assert.isDefined(sink);
        yield* sink?.keep({ providerThreadId, details: [detail] }) ?? Effect.void;
        yield* manager.release({ providerSessionId, reason: "idle_timeout" });

        assert.deepEqual(
          yield* cache.get({ providerThreadId, category: "memory_files" }),
          Option.some(detail),
        );
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            beforeOpen: (input) => Effect.sync(() => void sinks.push(input.contextWindowDetails)),
            contextWindowDetailCacheLayer: ContextWindowDetailCache.layer,
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 cleans up an open interrupted mid-handshake", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const handshakeStarted = yield* Deferred.make<void>();
    const holdHandshake = yield* Ref.make(true);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-interrupted-open");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });

      const opening = yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(handshakeStarted);
      const issued = (yield* Ref.get(mcpConfigs)).at(-1);
      const token = issued?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);
      assert.isDefined(yield* registry.resolve(token!));

      yield* Fiber.interrupt(opening);

      assert.equal((yield* Ref.get(state)).closeCount, 1);
      assert.isUndefined(yield* registry.resolve(token!));
      assert.isUndefined(yield* mcpSessions.read(threadId));
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));

      yield* Ref.set(holdHandshake, false);
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const replacement = (yield* Ref.get(mcpConfigs)).at(-1);
      const replacementToken = replacement?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(replacementToken);
      assert.notEqual(replacementToken, token);
      const projection = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(projection.providerSessions.at(-1)?.status, "ready");

      yield* manager.close(providerSessionId);
      assert.isUndefined(yield* registry.resolve(replacementToken!));
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          mcpConfigs,
          beforeOpen: () =>
            Ref.get(holdHandshake).pipe(
              Effect.flatMap((hold) =>
                hold
                  ? Deferred.succeed(handshakeStarted, undefined).pipe(Effect.andThen(Effect.never))
                  : Effect.void,
              ),
            ),
          spawnBeforeOpen: true,
        }),
      ),
    );
  }),
);

// regression: #15571 an interrupted session start did not clean up
it.effect(
  "ProviderSessionManagerV2 keeps a shared session a sibling is busy on when releasing",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const stopping = ThreadId.make("thread-provider-session-manager-release-stopping");
        const sibling = ThreadId.make("thread-provider-session-manager-release-sibling");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: stopping, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: sibling, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: stopping,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: sibling,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const providerThreadOf = (threadId: ThreadId) =>
          makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: `native-${threadId}`,
          });
        const runId = idAllocator.derive.run({ threadId: sibling, ordinal: 1 });
        yield* runtime.startTurn({
          appThread: (yield* projectionStore.getThreadProjection(sibling)).thread,
          threadId: sibling,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId }),
          providerThread: providerThreadOf(sibling),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* idAllocator.allocate.message({ threadId: sibling, ordinal: 1 }),
            text: "turn",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        const release = (own: ThreadId) =>
          manager.releaseUnlessBusy({
            providerSessionId,
            ownProviderThreadIds: [providerThreadOf(own).id],
            throughRunOrdinal: 1,
            reason: "manual_shutdown",
          });

        assert.isFalse(yield* release(stopping));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.isTrue(yield* release(sibling));
        assert.isFalse(yield* manager.isLive(providerSessionId));

        // A turn that starts on a runtime released meanwhile fails instead of running on it.
        const startOnReleasedRuntime = Effect.gen(function* () {
          const lateRunId = idAllocator.derive.run({ threadId: stopping, ordinal: 1 });
          return yield* Effect.flip(
            runtime.startTurn({
              appThread: (yield* projectionStore.getThreadProjection(stopping)).thread,
              threadId: stopping,
              runId: lateRunId,
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: idAllocator.derive.runAttempt({ runId: lateRunId, attemptOrdinal: 1 }),
              rootNodeId: idAllocator.derive.rootNode({ runId: lateRunId }),
              providerThread: providerThreadOf(stopping),
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: yield* idAllocator.allocate.message({ threadId: stopping, ordinal: 1 }),
                text: "turn",
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            }),
          );
        });
        assert.equal((yield* startOnReleasedRuntime)._tag, "ProviderAdapterTurnStartError");

        // Nor may it leave its turn busy on a replacement opened under the same id.
        yield* manager.open({
          threadId: sibling,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        assert.equal((yield* startOnReleasedRuntime)._tag, "ProviderAdapterTurnStartError");
        assert.isTrue(yield* release(sibling));
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60 * 60_000 })));
    }),
);

it.effect.each([
  { resume: "native resume", supportsNativeResume: true, minutes: 2 },
  { resume: "native resume and a viewer", supportsNativeResume: true, viewed: true, minutes: 8 },
  { resume: "no native resume", supportsNativeResume: false, minutes: 30 },
  {
    resume: "turn resume but no restart resume",
    supportsNativeResume: true,
    canResumeAfterRestart: false,
    minutes: 30,
  },
  {
    resume: "restart resume and its own idle timeout",
    supportsNativeResume: true,
    canResumeAfterRestart: true,
    runtimeIdleTimeoutMs: 30 * 60_000,
    minutes: 30,
  },
])(
  "ProviderSessionManagerV2 releases an idle session with $resume after $minutes minutes",
  ({ supportsNativeResume, canResumeAfterRestart, runtimeIdleTimeoutMs, viewed, minutes }) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const capabilities = {
        ...CodexCapabilities,
        turns: { ...CodexCapabilities.turns, supportsNativeResume },
      };
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const threadId = ThreadId.make("thread-default-idle-timeout");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        if (viewed) {
          yield* (yield* ThreadViewers.ThreadViewers).view(threadId);
          const thread = { idAllocator, threadId, providerSessionId, now: yield* DateTime.now };
          const previous = makeProviderThread({ ...thread, nativeThreadId: "before-clear" });
          yield* runtime.resumeThread({ providerThread: previous });
          yield* manager.holdForTurnStart(
            { providerSessionId, providerThreadId: previous.id, runOrdinal: 1 },
            Effect.void,
          );
          yield* runtime.resumeThread({ providerThread: makeProviderThread(thread) });
        }
        yield* TestClock.adjust(minutes * 60_000 - 1_000);
        assert.isTrue(yield* manager.isLive(providerSessionId));
        if (viewed) {
          assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["before-clear"]);
        }
        yield* TestClock.adjust("1 second");
        assert.isFalse(yield* manager.isLive(providerSessionId));
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            capabilities,
            ...(canResumeAfterRestart === undefined ? {} : { canResumeAfterRestart }),
            ...(runtimeIdleTimeoutMs === undefined ? {} : { runtimeIdleTimeoutMs }),
          }),
        ),
      );
    }),
);

it.effect.each(["completed", "stalled"] as const)(
  "ProviderSessionManagerV2 defers idle release for a background compaction up to the pin limit (%s)",
  (outcome) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-background-compaction");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });
        const preparing = yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection,
        }).pipe(Effect.scoped, Effect.forkChild);

        yield* Deferred.await(started);
        yield* TestClock.adjust("2 minutes");
        assert.isTrue(yield* manager.isLive(providerSessionId));
        if (outcome === "completed") {
          yield* Deferred.succeed(finish, undefined);
          const prepared = yield* Fiber.join(preparing);
          // A ready copy is lost with its session, so the pin holds until the copy is discarded.
          yield* TestClock.adjust("2 minutes");
          assert.isTrue(yield* manager.isLive(providerSessionId));
          yield* runtime.discardPreparedCompaction!(prepared!);
        }
        yield* TestClock.adjust(outcome === "stalled" ? "4 minutes" : "2 minutes");
        assert.isFalse(yield* manager.isLive(providerSessionId));
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            capabilities: ExclusiveCapabilities,
            maxIdlePinMs: 4 * 60_000,
            prepareCompaction: () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.as({
                  nativeThreadId: "copy",
                  sourceNativeThreadId: "native-thread",
                  cutPoint: "cut",
                }),
              ),
          }),
        ),
      );
    }),
);

it.effect.each(["completed", "interrupted"] as const)(
  "ProviderSessionManagerV2 keeps a session while its baseline waits, then releases it (%s)",
  (outcome) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-turn-start-waits-on-baseline");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
          nativeThreadId: `native-${threadId}`,
        });
        const baselineDone = yield* Deferred.make<void>();
        const baselineStarted = yield* Deferred.make<void>();
        const waiting = yield* manager
          .holdForTurnStart(
            { providerSessionId, providerThreadId: providerThread.id, runOrdinal: 1 },
            Deferred.succeed(baselineStarted, undefined).pipe(
              Effect.andThen(Deferred.await(baselineDone)),
            ),
          )
          .pipe(Effect.forkChild);

        yield* Deferred.await(baselineStarted);
        yield* TestClock.adjust("5 seconds");
        assert.isTrue(yield* manager.isLive(providerSessionId));

        if (outcome === "interrupted") yield* Fiber.interrupt(waiting);
        else {
          yield* Deferred.succeed(baselineDone, undefined);
          yield* Fiber.join(waiting);
        }
        yield* TestClock.adjust("2 seconds");
        assert.isFalse(yield* manager.isLive(providerSessionId));
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000 })));
    }),
);
it.effect("ProviderSessionManagerV2 interrupts event subscriptions on server shutdown", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-shutdown-subscription");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const bufferedSubscription = yield* runtime.subscribeEvents!();
      const activeSubscription = yield* runtime.subscribeEvents!();
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      yield* Queue.offer(adapterQueue!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: runtime.providerSession,
      });
      assert.isTrue(Option.isSome(yield* activeSubscription.events.pipe(Stream.runHead)));

      yield* manager.shutdown;

      const exit = yield* bufferedSubscription.events.pipe(Stream.runCollect, Effect.exit);
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
  }),
);

it.effect("ProviderSessionManagerV2 drains subscribers when the provider stops", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const unloads = yield* Queue.unbounded<string>();
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-provider-stop");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const subscription = yield* runtime.subscribeEvents!();
      const collected = yield* subscription.events.pipe(Stream.runCollect, Effect.forkScoped);
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      const providerThreadId = idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "provider-stop-thread",
      });
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: CODEX_DRIVER,
        nativeTurnId: "provider-stop-turn",
      });
      yield* Queue.offer(adapterQueue!, {
        type: "turn.terminal",
        driver: CODEX_DRIVER,
        providerThreadId,
        providerTurnId,
        runOrdinal: 1,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Queue.offer(adapterQueue!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: {
          ...runtime.providerSession,
          status: "stopped",
          updatedAt: now,
        },
      });
      yield* Queue.end(adapterQueue!);

      const events = Array.from(yield* Fiber.join(collected));
      assert.deepEqual(
        events.map((event) => event.type),
        ["turn.terminal", "provider_session.updated"],
      );
      assert.equal(yield* Queue.take(unloads), "close");
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, unloads })));
  }),
);

it.effect(
  "ProviderSessionManagerV2 sweeps a released thread's cut-off tool calls once, not once per subscriber",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const sweeps: ToolCallSweepGate = {
        arrivals: yield* Queue.unbounded<ThreadId>(),
        gate: yield* Deferred.make<void>(),
      };
      const subscriberCount = 4;
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-release-sweep");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "provider-thread.updated",
              threadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
            },
          ],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const consumers = yield* Effect.forEach(Array.from({ length: subscriberCount }), () =>
          runtime.subscribeEvents!().pipe(
            Effect.flatMap((subscription) =>
              subscription.events.pipe(Stream.runDrain, Effect.exit, Effect.forkScoped),
            ),
          ),
        );
        const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(adapterQueue);
        yield* Queue.offer(adapterQueue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: { ...runtime.providerSession, status: "stopped", updatedAt: now },
        });
        yield* Queue.end(adapterQueue!);
        yield* Effect.forEach(consumers, Fiber.join, { discard: true });
        // Every subscriber has closed, so each post-drain sweep has been started.
        yield* Effect.yieldNow;

        // One sweep for the release records and one post-drain sweep for the single thread.
        const sweepsStarted = yield* Queue.size(sweeps.arrivals);
        yield* Deferred.succeed(sweeps.gate, undefined);
        assert.isAtMost(sweepsStarted, 2);
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, toolCallSweepGate: sweeps })),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 issues MCP credentials before opening and revokes them on close",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-mcp");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.equal(captured?.threadId, threadId);
        assert.equal(captured?.providerInstanceId, modelSelection.instanceId);
        assert.equal(captured?.endpoint, "http://127.0.0.1:43123/mcp");
        const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(token);
        const resolved = yield* registry.resolve(token!);
        assert.equal(resolved?.thread.threadId, threadId);
        assert.deepEqual(
          resolved?.capabilities,
          new Set(["preview", "orchestration", "worktree", "pull-requests", "issues"]),
        );

        assert.isFalse(yield* captured!.hasPendingWake!);

        yield* manager.close(providerSessionId);
        assert.isUndefined(yield* mcpSessions.read(threadId));
        assert.isUndefined(yield* registry.resolve(token!));
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 withholds the preview capability when agent browser access is off",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-no-browser");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.equal(captured?.browserToolsAvailable, false);
        const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
        const resolved = yield* registry.resolve(token!);
        assert.deepEqual(
          resolved?.capabilities,
          new Set(["orchestration", "worktree", "pull-requests", "issues"]),
        );

        yield* manager.close(providerSessionId);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
            serverSettingsLayer: ServerSettings.layerTest({
              enableAgentBrowserAccess: false,
            }).pipe(Layer.orDie),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 honors a project browser-access opt-out", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: true,
      projectOverride: false,
    });
    assert.isDefined(captured);
    assert.equal(captured?.browserToolsAvailable, false);
  }),
);

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

it.effect.each([
  "codex",
  "claudeAgent",
  "cursor",
  "fx",
  "opencode",
  "antigravity",
  "kiro",
  "pi",
  "muse",
  "acp",
  "grok",
  "custom",
])("#698/AC-1 ProviderSessionManagerV2 scopes memory independently of user-files for %s", (name) =>
  Effect.gen(function* () {
    const driver = ProviderDriverKind.make(name);
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`thread-provider-session-manager-user-files-${driver}`);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const projectId = ProjectId.make("project-memory");
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now, projectId })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      const token = (yield* Ref.get(mcpConfigs))[0]?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);
      const resolved = yield* registry.resolve(token!);
      assert.equal(resolved?.capabilities.has("user-files"), driver === CLAUDE_DRIVER);

      assert.isDefined(resolved);
      assert.equal(resolved.thread.projectId, projectId);
      assert.deepEqual(yield* registry.resolveMemorySource(resolved), {
        kind: "absent",
        projectId,
      });
      const calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }> = [];
      const syncCalls: string[] = [];
      const local = { path: "", snippet: "local", title: "Page", rank: 1 };
      const stale = { path: "imports/claude/other.md", snippet: "other account" };
      let onCall: (() => void) | undefined;
      let response: unknown;
      let failure: "unavailable" | "page_not_found" | "precondition_failed" | undefined;
      const memoryLayer = Memory.layer.pipe(
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.succeed(Memory.Storage, {
            directory: "/fixture/owned-memory",
            load: Effect.succeed("shared" as const),
            save: () => Effect.void,
          }),
        ),
        Layer.provide(
          Layer.succeed(Memory.Runtime, {
            start: () => {
              const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
              const exited = Deferred.makeUnsafe<void>();
              Deferred.doneUnsafe(
                ready,
                Effect.succeed({
                  instanceId: "owned",
                  sendHookBatch: () => Effect.fail("unavailable" as const),
                  callTool: (name, args) =>
                    failure !== undefined
                      ? Effect.fail(failure)
                      : args.max_chars !== undefined
                        ? Effect.suspend(() => {
                            syncCalls.push(name);
                            return Effect.fail("page_not_found" as const);
                          })
                        : Effect.sync(() => {
                            if (
                              name === "memory_write_page" &&
                              String(args.path).startsWith("imports/claude/")
                            ) {
                              local.path = String(args.path);
                              syncCalls.push(name);
                              return {
                                content: [
                                  {
                                    type: "text",
                                    text: JSON.stringify({
                                      path: args.path,
                                      page_id: "01960000-0000-7000-8000-000000000001",
                                    }),
                                  },
                                ],
                              };
                            }
                            // This project has no global pages; the global query is the empty one.
                            if (
                              JSON.stringify(args.scopes) ===
                              JSON.stringify([memoryLayerScope("global", projectId)])
                            )
                              return { content: [{ type: "text", text: '{"hits":[]}' }] };
                            calls.push({ name, args });
                            onCall?.();
                            if (response === null)
                              return {
                                isError: true,
                                content: [{ type: "text", text: "private diagnostic" }],
                              };
                            return {
                              content: [
                                {
                                  type: "text",
                                  text: JSON.stringify(
                                    name === "memory_write_page"
                                      ? { page_id: "new", path: args.path }
                                      : response,
                                  ),
                                },
                              ],
                            };
                          }),
                }),
              );
              return { ready, exited, requestStop: () => Deferred.doneUnsafe(exited, Effect.void) };
            },
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const memory = yield* Memory.OwnedMemory;
        yield* TestClock.adjust(0);
        const instance = Option.getOrThrow(yield* memory.getInstance);
        const read = { operation: "read", instanceId: instance.instanceId, projectId } as const;
        const query = {
          operation: "query",
          query: "local",
          global: true,
          workspace: "other",
          project: "other",
        } as const;
        let imports = 0;
        const adapter = ImportedMemory.of({
          importedPaths: () => Effect.succeed(new Set([local.path])),
          forSession: () =>
            Effect.sync(() => {
              imports++;
              return instance;
            }),
        });
        const dispatch = (input: Parameters<typeof dispatchMemory>[1]) =>
          dispatchMemory(resolved, input).pipe(
            Effect.provide(
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({ AHRENA_MEMORY_LEARNING: "automatic" }),
              ),
            ),
            Effect.provideService(ImportedMemory, adapter),
          );
        const logs: unknown[] = [];
        const logger = Logger.layer([Logger.make(({ message }) => void logs.push(message))]);
        assert.deepEqual(yield* dispatchMemory(resolved, query).pipe(Effect.provide(logger)), {
          status: "skip",
        });
        assert.deepEqual(logs, []);
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const thread = yield* store.findThread(threadId);
        assert.isNotNull(thread);
        const otherProject = {
          ...store,
          findThread: () => Effect.succeed({ ...thread, projectId: ProjectId.make("other") }),
        };
        assert.deepEqual(
          yield* dispatch(query).pipe(
            Effect.provideService(ProjectionStore.ProjectionStoreV2, otherProject),
          ),
          { status: "deny" },
        );
        assert.equal(imports, 0);
        const failed = new ProjectionStore.ProjectionStoreReadError({
          threadId,
          cause: "private diagnostic",
        });
        assert.deepEqual(
          yield* dispatch(query).pipe(
            Effect.provideService(ProjectionStore.ProjectionStoreV2, {
              ...store,
              findThread: () => Effect.fail(failed),
            }),
            Effect.provide(logger),
          ),
          { status: "skip" },
        );
        failure = "unavailable";
        assert.deepEqual(yield* dispatch(query).pipe(Effect.provide(logger)), { status: "skip" });
        failure = undefined;
        assert.deepEqual(logs, [
          ["memory.dispatch-failed", { operation: "query", category: "projection" }],
          ["memory.dispatch-failed", { operation: "query", category: "transport" }],
        ]);
        assert.equal(calls.length, 0);
        const coordinates = {
          workspace: "ahrena",
          project: "p-cab65c3cd39b0b6c5587a08c0b30a6502f6805e15cb0bad92039484b8b14975d",
        };
        const foreign = { path: "learnings/x.md", snippet: "foreign" };
        response = {
          hits: [
            local,
            stale,
            { ...local, ...coordinates, path: "learnings/b.md" },
            { ...foreign, ...coordinates, project: "other" },
            { ...foreign, ...coordinates, workspace: "other" },
            { ...foreign, workspace: coordinates.workspace },
            { ...foreign, project: coordinates.project },
            { ...foreign, scope: "profile" },
            { ...foreign, scope: "global" },
          ],
          raw_hits: [foreign],
          global_scope_hits: [foreign],
        };
        const directory = yield* Effect.acquireRelease(
          Effect.promise(async () =>
            NodeFS.promises.realpath(
              await NodeFS.promises.mkdtemp(NodePath.resolve(".gateway-memory-")),
            ),
          ),
          (dir) => Effect.promise(() => NodeFS.promises.rm(dir, { recursive: true, force: true })),
        );
        yield* Effect.promise(() =>
          NodeFS.promises.writeFile(NodePath.join(directory, "MEMORY.md"), "Decision"),
        );
        const integration = makeClaudeMemorySessions({
          memory,
          registry,
          sessions: yield* McpProviderSessions.McpProviderSessions,
          resolveSource: () => Effect.succeed({ kind: "claude" as const, projectId, directory }),
        });
        const prepared = dispatchMemory(resolved, query).pipe(
          Effect.provideService(ImportedMemory, {
            ...adapter,
            ...integration.importedMemory,
            prepare: integration.prepare,
          }),
        );
        assert.deepEqual(yield* prepared, {
          status: "context-only",
          pages: [
            { path: local.path, text: "local" },
            { path: "learnings/b.md", text: "local" },
          ],
        });
        assert.deepEqual(syncCalls, ["memory_read_page", "memory_write_page"]);
        assert.deepEqual(calls.at(-1), {
          name: "memory_query",
          args: { scopes: [coordinates], query: "local", global: false },
        });
        const page = {
          operation: "read",
          path: local.path,
          include_related: true,
        } as const;
        response = { path: page.path, body: "context", related: [{ body: "foreign" }] };
        assert.deepEqual(yield* dispatch(page), {
          status: "context-only",
          pages: [{ path: page.path, text: "context" }],
        });
        assert.deepEqual(calls.at(-1), {
          name: "memory_read_page",
          args: { ...coordinates, path: page.path, include_related: false },
        });
        response = { path: "other", body: "wrong" };
        assert.deepEqual(yield* dispatch(page), { status: "skip" });
        assert.deepEqual(yield* dispatch({ ...page, path: "imports/claude/../a.md" }), {
          status: "deny",
        });

        response = null;
        assert.deepEqual(yield* dispatch(query), { status: "skip" });
        response = {};
        const messageId = MessageId.make("memory-message");
        const learning = {
          operation: "write",
          messageId,
          text: "Feedback: respostas curtas",
          evidence: { kind: "decision", source: "user" },
          path: "imports/claude/a.md",
        } as const;
        assert.deepEqual(yield* dispatch(learning), { status: "deny" });
        for (const createdBy of ["agent", "user"] as const) {
          yield* eventSink.write({
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId }),
                type: "message.updated",
                threadId,
                occurredAt: now,
                payload: {
                  id: messageId,
                  threadId,
                  runId: null,
                  nodeId: null,
                  role: "user",
                  text: learning.text,
                  attachments: [],
                  streaming: false,
                  createdBy,
                  creationSource: "web",
                  createdAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
          assert.deepEqual(yield* dispatch(learning), {
            status: createdBy === "agent" ? "deny" : "written",
          });
        }
        assert.deepEqual(
          yield* dispatchMemory(resolved, learning).pipe(
            Effect.provideService(ImportedMemory, adapter),
          ),
          { status: "deny" },
        );
        const beforeFabrication = imports;
        assert.deepEqual(yield* dispatch({ ...learning, text: "Decision: fabricated" }), {
          status: "deny",
        });
        assert.equal(imports, beforeFabrication);
        const decisions = makeClaudeMemorySessions({
          memory,
          registry,
          sessions: yield* McpProviderSessions.McpProviderSessions,
          resolveSource: (_, scope) => registry.resolveMemorySource(scope),
        });
        yield* decisions.prepare(resolved);
        const auto = (credentialId: string) =>
          recordAutoMemory(threadId, credentialId, messageId, learning.text).pipe(
            Effect.provideService(ImportedMemory, decisions.importedMemory),
          );
        assert.deepEqual(yield* auto("expired"), { status: "deny" });
        assert.equal((yield* auto(resolved.thread.providerSessionId)).status, "proposed");
        assert.deepEqual(yield* dispatch(learning), { status: "written" });
        assert.equal(calls.length, 6);
        const path = calls.at(-1)?.args.path;
        assert.match(String(path), /^learnings\/[a-f0-9]{64}\.md$/);
        assert.deepEqual(calls.at(-1), {
          name: "memory_write_page",
          args: {
            ...memoryLayerScope("global", projectId),
            path,
            body: learning.text,
            create_only: true,
          },
        });
        failure = "page_not_found";
        assert.deepEqual(yield* dispatch(page).pipe(Effect.provide(logger)), { status: "skip" });
        failure = "precondition_failed";
        assert.deepEqual(yield* dispatch(learning).pipe(Effect.provide(logger)), {
          status: "skip",
        });
        failure = undefined;
        assert.deepEqual(logs.slice(2), [
          ["memory.dispatch-failed", { operation: "read", category: "page_not_found" }],
          ["memory.dispatch-failed", { operation: "write", category: "precondition_failed" }],
        ]);
        const check = gatewayMemoryAccess(resolved, instance, read);
        assert.equal(yield* check, "context-only");
        for (const thread of [
          { ...resolved.thread, projectId: ProjectId.make("other") },
          { ...resolved.thread, providerInstanceId: ProviderInstanceId.make("other") },
          { ...resolved.thread, providerSessionId: "expired" },
        ]) {
          assert.equal(yield* gatewayMemoryAccess({ ...resolved, thread }, instance, read), "deny");
        }
        assert.equal(
          yield* gatewayMemoryAccess(resolved, instance, { ...read, projectId: "other" }),
          "deny",
        );
        assert.equal(
          yield* gatewayMemoryAccess(resolved, instance, { ...read, instanceId: "other" }),
          "deny",
        );
        const write = { ...read, operation: "write", text: "Use local fixtures" } as const;
        const evidence = { ...write, threadId, kind: "decision", source: "user" } as const;
        const forged = { ...write, evidence, name: "ai-memory" };
        assert.equal(yield* gatewayMemoryAccess(resolved, instance, forged), "deny");
        assert.equal(yield* gatewayMemoryAccess(resolved, instance, write, evidence), "write");
        assert.equal(
          yield* gatewayMemoryAccess(resolved, instance, write, { ...evidence, source: "memory" }),
          "deny",
        );
        assert.equal(calls.length, 6);
        const native = { path: String(path), snippet: learning.text };
        const withoutSource = (input: Parameters<typeof dispatchMemory>[1]) =>
          dispatchMemory(resolved, input).pipe(
            Effect.provideService(ImportedMemory, decisions.importedMemory),
          );
        response = { hits: [local, native] };
        assert.deepEqual(yield* withoutSource(query), {
          status: "context-only",
          pages: [{ path: native.path, text: learning.text }],
        });
        assert.deepEqual(calls.at(-1)?.args, {
          scopes: [coordinates],
          query: "local",
          global: false,
        });
        response = { path, body: learning.text };
        assert.deepEqual(yield* withoutSource({ operation: "read", path: native.path }), {
          status: "context-only",
          pages: [{ path: native.path, text: learning.text }],
        });
        const beforeDenied = calls.length;
        response = { path: page.path, body: "private" };
        assert.deepEqual(yield* withoutSource(page), { status: "deny" });
        assert.deepEqual(yield* dispatch({ ...page, path: stale.path }), { status: "deny" });
        assert.equal(calls.length, beforeDenied);
        const allowed = new Set<string>();
        let valid = true;
        const changing = (input: Parameters<typeof dispatchMemory>[1]) =>
          dispatchMemory(resolved, input).pipe(
            Effect.provideService(ImportedMemory, {
              forSession: () => Effect.succeed(valid ? instance : undefined),
              importedPaths: () => Effect.succeed(allowed),
            }),
          );
        assert.deepEqual(yield* changing(page), { status: "deny" });
        assert.equal(calls.length, beforeDenied);
        allowed.add(local.path);
        onCall = () => {
          allowed.delete(local.path);
          allowed.add(stale.path);
        };
        assert.deepEqual(yield* changing(page), { status: "skip" });
        allowed.delete(stale.path);
        allowed.add(local.path);
        response = { hits: [local, stale] };
        assert.deepEqual(yield* changing(query), { status: "context-only", pages: [] });
        onCall = () => {
          valid = false;
        };
        assert.deepEqual(yield* changing(query), { status: "skip" });
        onCall = undefined;
        response = { hits: [local] };
        for (const first of ["not-ready", "defect", "interrupted"] as const) {
          let attempts = 0;
          const retry = dispatchMemory(resolved, query).pipe(
            Effect.provideService(ImportedMemory, {
              ...adapter,
              forSession: () => Effect.sync(() => (attempts >= 2 ? instance : undefined)),
              prepare: () =>
                Effect.suspend(() => {
                  attempts++;
                  if (attempts > 1) return Effect.void;
                  if (first === "interrupted") return Effect.interrupt;
                  return first === "defect"
                    ? Effect.die("private preparation detail")
                    : Effect.void;
                }),
            }),
            Effect.provide(logger),
          );
          if (first === "interrupted") {
            assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(retry)));
          } else {
            assert.deepEqual(yield* retry, { status: "skip" });
          }
          assert.deepEqual(yield* retry, {
            status: "context-only",
            pages: [{ path: local.path, text: local.snippet }],
          });
          assert.equal(attempts, 2);
        }
        response = { hits: [local], path: local.path, body: "verified page" };
        const lookup = (id: string) =>
          readAutoMemory(threadId, id, "local").pipe(
            Effect.provideService(ImportedMemory, adapter),
          );
        assert.isUndefined(yield* lookup("expired"));
        assert.deepEqual(yield* lookup(resolved.thread.providerSessionId), [
          { path: local.path, text: "verified page" },
        ]);
        assert.deepEqual(
          calls.slice(-2).map((call) => call.name),
          ["memory_query", "memory_read_page"],
        );
        response = { hits: [local], path: "learnings/foreign.md", body: "never forward" };
        assert.isUndefined(yield* lookup(resolved.thread.providerSessionId));
        response = { hits: [] };
        assert.deepEqual(yield* lookup(resolved.thread.providerSessionId), []);
        response = { hits: [local] };
        const afterRetries = calls.length;
        assert.deepEqual(logs.at(-1), [
          "memory.dispatch-failed",
          { operation: "prepare", category: "import" },
        ]);
        const started = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const revoked = yield* Deferred.make<void>();
        const revocable = Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
          ...registry,
          isActive: (scope) =>
            Effect.gen(function* () {
              if (yield* Deferred.isDone(revoked)) return false;
              return yield* registry.isActive(scope);
            }),
        });
        let preparations = 0;
        const second = yield* Deferred.make<void>();
        const slow = dispatchMemory(resolved, query).pipe(
          Effect.provideService(ImportedMemory, {
            forSession: () =>
              Effect.gen(function* () {
                if (yield* Deferred.isDone(resume)) return instance;
                if (preparations) yield* Deferred.succeed(second, undefined);
                return undefined;
              }),
            prepare: () =>
              Effect.gen(function* () {
                preparations++;
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(resume);
              }),
          }),
          revocable,
        );
        const waiting = yield* Effect.forkChild(slow);
        yield* Deferred.await(started);
        const concurrent = yield* Effect.forkChild(slow);
        yield* Deferred.await(second);
        yield* Deferred.succeed(revoked, undefined);
        yield* Deferred.succeed(resume, undefined);
        assert.deepEqual(yield* Fiber.join(concurrent), { status: "deny" });
        assert.equal(preparations, 1);
        assert.deepEqual(yield* Fiber.join(waiting), { status: "deny" });
        const beforeRetry = imports;
        assert.deepEqual(yield* dispatch(query).pipe(revocable), { status: "deny" });
        assert.equal(imports, beforeRetry);
        assert.equal(calls.length, afterRetries);
        yield* memory.setEnabled(false);
        assert.equal(yield* check, "skip");
        assert.deepEqual(yield* dispatch(query), { status: "skip" });
        yield* memory.setEnabled(true, "shared");
        yield* TestClock.adjust(0);
        const current = yield* memory.getInstance;
        assert.equal(
          yield* gatewayMemoryAccess(resolved, Option.getOrThrow(current), read),
          "context-only",
        );
        assert.equal(yield* check, "deny");
        assert.deepEqual(yield* dispatch(query), { status: "deny" });
        assert.equal(calls.length, afterRetries);
        const active = Option.getOrThrow(current);
        assert.deepEqual(
          yield* dispatchMemory(resolved, query).pipe(
            Effect.provideService(ImportedMemory, { forSession: () => Effect.succeed(active) }),
          ),
          { status: "deny" },
        );
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        yield* registry.revokeThread(threadId);
        const beforeRevoked = imports;
        assert.deepEqual(yield* dispatch(query), { status: "deny" });
        assert.equal(imports, beforeRevoked);
        assert.equal(calls.length, afterRetries);
        assert.equal(
          (yield* sessions.read(threadId))?.providerSessionId,
          resolved.thread.providerSessionId,
        );
        assert.deepEqual(
          [
            yield* gatewayMemoryAccess(resolved, active, read),
            yield* gatewayMemoryAccess(resolved, active, write, evidence),
          ],
          ["deny", "deny"],
        );
        yield* manager.close(providerSessionId);
        assert.equal(
          yield* gatewayMemoryAccess(resolved, Option.getOrThrow(current), read),
          "deny",
        );
      }).pipe(Effect.scoped, Effect.provide(memoryLayer));
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          driver,
          serverSettingsLayer: ServerSettings.layerTest(),
        }),
      ),
    );
  }),
);

it.effect(
  "#698/AC-2 a shared Claude runtime keeps only launch project decisions on attach and reuse",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        const now = yield* DateTime.now;
        const projectId = ProjectId.make("launch");
        for (const [name, project] of [
          ["first", projectId],
          ["attached", projectId],
          ["other", ProjectId.make("other")],
        ] as const) {
          const threadId = ThreadId.make(name);
          yield* eventSink.write({
            events: [
              yield* makeThreadCreatedEvent({ idAllocator, threadId, now, projectId: project }),
            ],
          });
          const open = manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
          yield* open;
          yield* open;
          const config = yield* sessions.read(threadId);
          assert.isDefined(config);
          const scope = yield* registry.resolve(config.authorizationHeader.slice(7));
          assert.isDefined(scope);
          assert.deepEqual(
            yield* registry.resolveMemorySource(scope),
            project === projectId ? { kind: "absent", projectId } : undefined,
            name,
          );
          if (name === "attached") {
            yield* registry.bindMemorySource(config.providerSessionId, {
              kind: "claude",
              directory: "/fixture/projects/-work-a-b/memory",
            });
            yield* open;
            assert.isUndefined(yield* registry.resolveMemorySource(scope));
          }
        }
        assert.equal((yield* Ref.get(state)).openCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            driver: CLAUDE_DRIVER,
            capabilities: CodexCapabilities,
            serverSettingsLayer: ServerSettings.layerTest(),
          }),
        ),
      );
    }),
);

// A credential issued before the instance's driver changed must not keep, or lack, user-files.
it.effect.each([
  {
    name: "#698/AC-2 a stored credential for another project is replaced",
    driver: CODEX_DRIVER,
    storedCapabilities: new Set(["preview"] as const),
    granted: false,
    projectId: ProjectId.make("previous-project"),
  },
  {
    name: "a stored credential without user-files is replaced for a claudeAgent instance",
    driver: CLAUDE_DRIVER,
    storedCapabilities: new Set(["preview"] as const),
    granted: true,
  },
  {
    name: "a stored credential with user-files is replaced for a non-Claude instance",
    driver: CODEX_DRIVER,
    storedCapabilities: new Set(["preview", "user-files"] as const),
    granted: false,
  },
])("ProviderSessionManagerV2 MCP credential: $name", (input) =>
  Effect.gen(function* () {
    const { driver, storedCapabilities, granted, projectId } = input;
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`thread-provider-session-manager-user-files-stale-${driver}`);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const stored = yield* registry.issue({
        threadId,
        providerInstanceId: modelSelection.instanceId,
        capabilities: storedCapabilities,
        projectId,
      });
      yield* mcpSessions.set({ ...stored.config, subagent: false });
      const storedToken = stored.config.authorizationHeader.replace(/^Bearer\s+/, "");

      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      const token = (yield* Ref.get(mcpConfigs))[0]?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);
      assert.isFalse(token === storedToken);
      assert.isUndefined(yield* registry.resolve(storedToken));
      const resolved = yield* registry.resolve(token!);
      assert.equal(resolved?.capabilities.has("user-files"), granted);

      yield* manager.close(providerSessionId);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          driver,
          ...(projectId ? { serverSettingsLayer: ServerSettings.layerTest() } : {}),
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 terminal detach revokes the thread's MCP credential", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-terminal-detach");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const issued = (yield* Ref.get(mcpConfigs)).at(-1);
      const token = issued?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(yield* registry.resolve(token!));

      yield* manager.detach({
        providerSessionId,
        threadId,
        detail: "Thread deleted.",
        revokeMcpCredential: true,
      });
      assert.isUndefined(yield* registry.resolve(token!));
      assert.isUndefined(yield* mcpSessions.read(threadId));
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000, mcpConfigs })));
  }),
);

it.effect.each([
  { name: "default load key", normalizeThreadLoadModelSelection: undefined },
  {
    name: "Codex load key",
    normalizeThreadLoadModelSelection: normalizeCodexThreadLoadModelSelection,
  },
])(
  "ProviderSessionManagerV2 opens one shared runtime, broadcasts events, and detaches threads independently ($name)",
  ({ normalizeThreadLoadModelSelection }) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const listening = yield* Ref.make(true);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-shared-runtime",
        });
        const firstThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-shared-runtime-a",
          projectId,
        });
        const secondThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-shared-runtime-b",
          projectId,
        });
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });

        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
          ],
        });
        const firstProviderThread = makeProviderThread({
          idAllocator,
          threadId: firstThreadId,
          providerSessionId,
          now,
        });
        const secondProviderThread = makeProviderThread({
          idAllocator,
          threadId: secondThreadId,
          providerSessionId,
          now,
          nativeThreadId: "native-thread-second",
        });
        const firstRunId = idAllocator.derive.run({ threadId: firstThreadId, ordinal: 1 });
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId: firstThreadId }),
              type: "provider-thread.updated",
              threadId: firstThreadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: firstProviderThread,
            },
            {
              id: yield* idAllocator.allocate.event({ threadId: firstThreadId }),
              type: "provider-turn.updated",
              threadId: firstThreadId,
              runId: firstRunId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: {
                id: idAllocator.derive.providerTurn({
                  driver: CODEX_DRIVER,
                  nativeTurnId: "native-turn-shared-runtime-a",
                }),
                providerThreadId: firstProviderThread.id,
                nodeId: idAllocator.derive.rootNode({ runId: firstRunId }),
                runAttemptId: null,
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            },
          ],
        });
        const firstRuntime = yield* manager.open({
          threadId: firstThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const secondRuntime = yield* manager.open({
          threadId: secondThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        assert.strictEqual(firstRuntime, secondRuntime);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        const resumeSecondThread = secondRuntime.resumeThread({
          providerThread: secondProviderThread,
          threadId: secondThreadId,
          modelSelection: {
            ...modelSelection,
            options: [{ id: "reasoningEffort", value: "medium" }],
          },
          runtimePolicy,
        });
        yield* resumeSecondThread;
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, 1);
        let resumeCount = 1;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const appThread = (yield* projectionStore.getThreadProjection(secondThreadId)).thread;
        const turnEvents = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(turnEvents);
        for (const [index, effort] of ["medium", "high", "medium"].entries()) {
          const selection = {
            ...modelSelection,
            options: [{ id: "reasoningEffort", value: effort }],
          } satisfies ModelSelection;
          yield* secondRuntime.resumeThread({
            providerThread: secondProviderThread,
            threadId: secondThreadId,
            modelSelection: selection,
            runtimePolicy,
          });
          const ordinal = index + 1;
          const runId = idAllocator.derive.run({ threadId: secondThreadId, ordinal });
          yield* secondRuntime.startTurn({
            appThread,
            threadId: secondThreadId,
            runId,
            runOrdinal: ordinal,
            providerTurnOrdinal: ordinal,
            attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
            rootNodeId: idAllocator.derive.rootNode({ runId }),
            providerThread: secondProviderThread,
            message: {
              createdBy: "user",
              creationSource: "web",
              messageId: yield* idAllocator.allocate.message({
                threadId: secondThreadId,
                ordinal,
              }),
              text: "turn",
              attachments: [],
            },
            modelSelection: selection,
            runtimePolicy,
          });
          const subscription = yield* secondRuntime.subscribeEvents!();
          const terminal = yield* subscription.events.pipe(
            Stream.filter((event) => event.type === "turn.terminal"),
            Stream.runHead,
            Effect.forkScoped,
          );
          yield* Queue.offer(turnEvents!, {
            type: "turn.terminal",
            driver: CODEX_DRIVER,
            providerThreadId: secondProviderThread.id,
            providerTurnId: idAllocator.derive.providerTurn({
              driver: CODEX_DRIVER,
              nativeTurnId: `native-effort-turn-${ordinal}`,
            }),
            runOrdinal: ordinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(terminal);
          if (normalizeThreadLoadModelSelection === undefined && index > 0) resumeCount++;
          assert.equal((yield* Ref.get(state)).resumeCount, resumeCount, `${effort} effort reload`);
        }
        // The viewer returns while a dev server is still keeping both idle timers alive.
        yield* TestClock.adjust("3 minutes");
        yield* (yield* ThreadViewers.ThreadViewers).view(secondThreadId);
        yield* Ref.set(listening, false);
        yield* TestClock.adjust("3 minutes");
        assert.isTrue(yield* manager.isLive(providerSessionId));
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, resumeCount);
        yield* secondRuntime.resumeThread({
          providerThread: secondProviderThread,
          threadId: secondThreadId,
          modelSelection: { ...modelSelection, model: "gpt-5.4-mini" },
          runtimePolicy,
        });
        assert.equal((yield* Ref.get(state)).resumeCount, ++resumeCount);
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, ++resumeCount);
        const subscribe = firstRuntime.subscribeEvents;
        assert.isDefined(subscribe);
        if (subscribe === undefined) return;
        const firstSubscription = yield* subscribe();
        const secondSubscription = yield* subscribe();
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: firstRuntime.providerSession,
        });
        const received = yield* Effect.all([
          firstSubscription.events.pipe(Stream.runHead),
          secondSubscription.events.pipe(Stream.runHead),
        ]);
        assert.isTrue(received.every(Option.isSome));
        assert.isTrue(
          received.every(
            (event) => Option.isSome(event) && event.value.type === "provider_session.updated",
          ),
        );

        yield* manager.detach({ providerSessionId, threadId: secondThreadId });
        yield* manager.open({
          threadId: secondThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, ++resumeCount);

        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, []);

        const reloadCases = [
          {
            name: "other model options",
            providerThread: secondProviderThread,
            selection: {
              ...modelSelection,
              options: [{ id: "serviceTier", value: "priority" }],
            },
            policy: runtimePolicy,
          },
          {
            name: "runtime policy",
            providerThread: secondProviderThread,
            selection: modelSelection,
            policy: { ...runtimePolicy, interactionMode: "plan" },
          },
        ] satisfies ReadonlyArray<{
          name: string;
          providerThread: OrchestrationV2ProviderThread;
          selection: ModelSelection;
          policy: ProviderAdapter.ProviderAdapterRuntimePolicy;
        }>;
        for (const { name, providerThread, selection, policy } of reloadCases) {
          const before = (yield* Ref.get(state)).resumeCount;
          yield* secondRuntime.resumeThread({
            providerThread,
            threadId: secondThreadId,
            modelSelection: selection,
            runtimePolicy: policy,
          });
          assert.equal((yield* Ref.get(state)).resumeCount, before + 1, `${name} did not reload`);
        }

        yield* manager.detach({ providerSessionId, threadId: firstThreadId });
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.equal((yield* Ref.get(state)).interruptCount, 1);
        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["native-thread"]);

        yield* manager.detach({ providerSessionId, threadId: secondThreadId });
        yield* TestClock.adjust("2 minutes");
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            ...(normalizeThreadLoadModelSelection === undefined
              ? {}
              : { normalizeThreadLoadModelSelection }),
            portDiscoveryLayer: PortScanner.layerTestWith({
              hasAgentServerForThreads: () => Ref.get(listening),
            }),
            serverSettingsLayer: ServerSettings.layerTest(),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 rejects a second thread when the provider runtime is exclusive",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-exclusive-runtime",
        });
        const firstThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-exclusive-runtime-a",
          projectId,
        });
        const secondThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-exclusive-runtime-b",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: firstThreadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
          ],
        });

        yield* manager.open({
          threadId: firstThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const error = yield* manager
          .open({
            threadId: secondThreadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          })
          .pipe(Effect.flip);

        assert.equal(error._tag, "ProviderSessionOpenError");
        assert.equal((yield* Ref.get(state)).openCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            capabilities: ExclusiveCapabilities,
            serverSettingsLayer: ServerSettings.layerTest(),
          }),
        ),
      );
    }),
);

it.effect.each(["missing", "file"] as const)(
  "rejects a %s workspace before opening a provider session",
  (workspaceState) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const cwd = `${root}/workspace`;
      if (workspaceState === "file") yield* fileSystem.writeFileString(cwd, "not a directory");
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const threadId = ThreadId.make(`thread-${workspaceState}-workspace`);
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({
              idAllocator,
              threadId,
              now: yield* DateTime.now,
            }),
          ],
        });
        const error = yield* manager
          .open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy: { ...runtimePolicy, cwd },
          })
          .pipe(Effect.flip);
        assert.instanceOf(error, ProviderWorkspaceMissingError);
        assert.equal(error.message, missingWorkspaceMessage(cwd));
        assert.equal((yield* Ref.get(state)).openCount, 0);
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions,
          [],
        );
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("ProviderSessionManagerV2 withholds device tools while device support is off", () =>
  Effect.gen(function* () {
    const global = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: false,
      projectOverride: false,
      enableAgentDeviceAccess: true,
      enableDeviceSupport: false,
    });
    assert.isFalse(
      global?.capabilities?.has("device"),
      "global agent device access granted device tools with device support off",
    );
    const project = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: false,
      projectOverride: false,
      deviceOverride: true,
      enableDeviceSupport: false,
    });
    assert.isFalse(
      project?.capabilities?.has("device"),
      "project agent device access granted device tools with device support off",
    );
    const missingProject = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: false,
      projectOverride: false,
      enableAgentDeviceAccess: true,
      enableDeviceSupport: false,
      projectExists: false,
    });
    assert.isFalse(
      missingProject?.capabilities?.has("device"),
      "agent device access granted device tools with device support off for a missing project",
    );
  }),
);

// regression: #49432 the four-hour idle pin cap killed background work that dies with its process
it.effect(
  "ProviderSessionManagerV2 defers idle release while an attached thread has a listening agent server, and releases on stop or detach",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const listeningThreads = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());
      const probes = yield* Queue.unbounded<boolean>();
      const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
      const portDiscoveryLayer = PortScanner.layerTestWith({
        hasAgentServerForThreads: (threadIds) =>
          Ref.get(listeningThreads).pipe(
            Effect.map((active) => [...threadIds].some((id) => active.has(id))),
            Effect.tap((found) => Queue.offer(probes, found)),
          ),
      });

      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-dev-server-pin",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-dev-server-pin",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* Ref.set(listeningThreads, new Set([threadId]));
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        const nextIdleCheck = TestClock.adjust("1 minute").pipe(
          Effect.andThen(
            Effect.raceFirst(
              Queue.take(probes).pipe(Effect.as("probed" as const)),
              Queue.take(eventStreamsEnded).pipe(Effect.as("released" as const)),
            ),
          ),
        );

        // Stays alive across idle checks even past maxIdlePinMs while the dev server listens.
        for (let minute = 0; minute < 5; minute += 1) {
          assert.equal(yield* nextIdleCheck, "probed");
        }
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        // Once the dev server stops, the next idle check releases the session.
        yield* Ref.set(listeningThreads, new Set());
        assert.equal(yield* nextIdleCheck, "probed");
        assert.equal(yield* Queue.take(eventStreamsEnded), providerSessionId);
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);

        // Explicit detach (settle/archive) still releases immediately even while a server listens.
        yield* Ref.set(listeningThreads, new Set([threadId]));
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        assert.isTrue(yield* manager.isLive(providerSessionId));
        yield* manager.detach({ providerSessionId, threadId, detail: "Thread settled." });
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 2);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            capabilities: ExclusiveCapabilities,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 2 * 60_000,
            backgroundTasksEndWithProcess: false,
            eventStreamsEnded,
            portDiscoveryLayer,
          }),
        ),
        Effect.scoped,
      );
    }),
);

it.effect("ProviderSessionManagerV2 refreshes a pinned idle session on command_output.delta", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const probes = yield* Queue.unbounded<boolean>();
    const appended = yield* Queue.unbounded<string>();
    const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
    const hasPendingBackgroundWork = Queue.offer(probes, true).pipe(Effect.as(true));
    const commandOutputLayer = Layer.succeed(CommandOutputHub.CommandOutputHub, {
      append: ({ chunk }) => Queue.offer(appended, chunk).pipe(Effect.asVoid),
      finish: () => Effect.void,
      subscribe: () => Stream.empty,
      withLiveOutput: Effect.succeed,
    });

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-delta-pin",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-delta-pin",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const itemId = idAllocator.derive.turnItemFromProviderItem({
        driver: CODEX_DRIVER,
        nativeItemId: "sh_long",
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const events = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;
      const emitDelta = (chunk: string) =>
        Queue.offer(events, {
          type: "command_output.delta",
          driver: CODEX_DRIVER,
          threadId,
          itemId,
          chunk,
        }).pipe(Effect.andThen(Queue.take(appended)));
      const nextIdleCheck = TestClock.adjust("1 minute").pipe(
        Effect.andThen(
          Effect.raceFirst(
            Queue.take(probes).pipe(Effect.as("probed" as const)),
            Queue.take(eventStreamsEnded).pipe(Effect.as("released" as const)),
          ),
        ),
      );

      // Delta output refreshes a pinned idle session so active background shells stay live past maxIdlePinMs.
      for (const chunk of ["step 1\n", "step 2\n", "step 3\n"]) {
        assert.equal(yield* nextIdleCheck, "probed");
        assert.equal(yield* emitDelta(chunk), chunk);
      }
      assert.isTrue(yield* manager.isLive(providerSessionId));

      // Once silent for maxIdlePinMs, the pin expires and releases the session.
      assert.equal(yield* nextIdleCheck, "probed");
      assert.equal(yield* nextIdleCheck, "probed");
      assert.equal(yield* nextIdleCheck, "probed");
      assert.equal(yield* Queue.take(eventStreamsEnded), providerSessionId);
      assert.isFalse(yield* manager.isLive(providerSessionId));
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          capabilities: ExclusiveCapabilities,
          idleTimeoutMs: 60_000,
          maxIdlePinMs: 2 * 60_000,
          backgroundTasksEndWithProcess: false,
          hasPendingBackgroundWork,
          eventStreamsEnded,
          commandOutputLayer,
        }),
      ),
      Effect.scoped,
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 archives a delivered delegated child only once across parent detaches",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const unloads = yield* Queue.unbounded<string>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const parentThreadId = ThreadId.make("thread-provider-session-manager-archive-once-parent");
        const parentRunId = idAllocator.derive.run({ threadId: parentThreadId, ordinal: 1 });
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        const childThreadId = ThreadId.make("thread-provider-session-manager-archive-once-child");
        const childRunId = idAllocator.derive.run({ threadId: childThreadId, ordinal: 1 });
        const taskId = idAllocator.derive.rootNode({ runId: childRunId });
        const forkThreadId = ThreadId.make("thread-provider-session-manager-archive-once-fork");
        const childProviderThread = makeProviderThread({
          idAllocator,
          threadId: childThreadId,
          providerSessionId,
          now,
          nativeThreadId: "native-archive-once-child",
        });
        const childCreated = yield* makeThreadCreatedEvent({
          idAllocator,
          threadId: childThreadId,
          now,
          delegatedBy: parentThreadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: parentThreadId, now }),
            {
              ...childCreated,
              payload: { ...childCreated.payload, forkedFrom: { type: "node", nodeId: taskId } },
            },
            yield* makeThreadCreatedEvent({ idAllocator, threadId: forkThreadId, now }),
            {
              id: yield* idAllocator.allocate.event({ threadId: childThreadId }),
              type: "provider-thread.updated",
              threadId: childThreadId,
              occurredAt: now,
              payload: childProviderThread,
            },
            {
              id: yield* idAllocator.allocate.event({ threadId: parentThreadId }),
              type: "subagent.updated",
              threadId: parentThreadId,
              nodeId: taskId,
              providerInstanceId: modelSelection.instanceId,
              occurredAt: now,
              payload: {
                id: taskId,
                threadId: parentThreadId,
                runId: parentRunId,
                parentNodeId: idAllocator.derive.rootNode({ runId: parentRunId }),
                origin: "app_owned",
                createdBy: "agent",
                driver: CODEX_DRIVER,
                providerInstanceId: modelSelection.instanceId,
                providerThreadId: childProviderThread.id,
                childThreadId,
                nativeTaskRef: null,
                prompt: "Delegated work",
                title: null,
                model: null,
                completionDelivery: { state: "delivered", observedByRunId: null },
                status: "completed",
                result: "Done.",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });

        // Each parent detach (settle, release, handoff) walks the parent's delegated children.
        const archivesOfChild = Effect.gen(function* () {
          yield* manager.open({
            threadId: parentThreadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          });
          yield* manager.detach({ providerSessionId, threadId: parentThreadId });
          return (yield* Queue.clear(unloads)).filter(
            (unload) => unload === "archive:native-archive-once-child",
          ).length;
        });
        assert.equal(yield* archivesOfChild, 1);
        // Codex already moved the rollout to archived_sessions; a second
        // thread/archive fails with "no rollout found for thread id".
        assert.equal(yield* archivesOfChild, 0);

        // A native fork of the archived child unarchives it; the next detach archives it again.
        const session = yield* manager.open({
          threadId: forkThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* session.forkThread({
          sourceProviderThread: childProviderThread,
          targetThreadId: forkThreadId,
        });
        assert.equal(yield* archivesOfChild, 1);
        assert.equal(yield* archivesOfChild, 0);
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000, unloads })), Effect.scoped);
    }),
);

const AUTO_MEMORY_FIXTURE = {
  index: "~/.claude/projects/acme-app/memory/MEMORY.md",
  transcript: "~/.claude/projects/acme-app/session-1.jsonl",
  otherIndex: "~/.claude/projects/other-app/memory/MEMORY.md",
};

it.effect.each([
  {
    name: "runtime receipt with local preparation",
    accepted: true,
    interaction: "status",
    preparation: "local_ready",
  },
  {
    name: "runtime receipt with effectful setup of a scratch workspace",
    accepted: true,
    interaction: "status",
    preparation: "effects_possible",
  },
  {
    name: "runtime receipt with unverified preparation",
    accepted: true,
    interaction: "status",
    preparation: "local_pending",
  },
  {
    name: "runtime receipt with a provider command carrying the preparation marker",
    accepted: false,
    workMessage: true,
    interaction: "status",
    preparation: "local_ready",
    forged: true,
  },
  { name: "no handoff", accepted: false },
  {
    name: "coordination evidence unavailable",
    accepted: false,
    readFailure: true,
    historical: true,
  },
  { name: "current handoff", accepted: true },
  { name: "historical handoff", accepted: false, historical: true },
  { name: "accepted followup", accepted: true, interaction: "followup" },
  { name: "observed status", accepted: false, interaction: "status" },
  {
    name: "new work after coordination receipt",
    accepted: false,
    interaction: "status",
    work: true,
  },
  {
    name: "resolved coordination",
    accepted: true,
    interaction: "status",
    resolution: "coordination",
  },
  { name: "unresolved blocked work", accepted: false, interaction: "status", pending: true },
  {
    name: "resolved blocker",
    accepted: true,
    interaction: "status",
    pending: true,
    resolution: "blocked",
  },
  {
    name: "coordination cannot resolve blocked work",
    accepted: false,
    interaction: "status",
    pending: true,
    resolution: "coordination",
  },
  {
    name: "restart requires fresh coordination",
    accepted: false,
    interaction: "status",
    resolution: "coordination",
    restart: true,
  },
  {
    name: "restart requires fresh blocker",
    accepted: false,
    interaction: "status",
    pending: true,
    resolution: "blocked",
    restart: true,
  },
  {
    name: "specialist action after coordination",
    accepted: false,
    workMessage: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
  },
  {
    name: "coordinator file change under an accepted delegate decision",
    accepted: true,
    interaction: "status",
    decision: "delegate",
    activity: true,
  },
  {
    name: "coordinator file change under an accepted continue decision",
    accepted: true,
    interaction: "status",
    decision: "continue",
    activity: true,
  },
  {
    name: "resumed turn under an answer decision carries the answer guard",
    accepted: true,
    interaction: "status",
    decision: "answer",
    guarded: true,
  },
  {
    name: "resumed turn under an answer decision on a provider that cannot enforce the guard",
    accepted: true,
    interaction: "status",
    decision: "answer",
    unenforced: true,
  },
  {
    name: "#698/AC-2 consult turn reading a legacy memory file is rejected",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    memory: true,
    command: `cat ${AUTO_MEMORY_FIXTURE.index}`,
  },
  {
    name: "#532/AC-5 consult turn reading a transcript beside the memory folder is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    memory: true,
    command: `cat ${AUTO_MEMORY_FIXTURE.transcript}`,
  },
  {
    name: "#532/AC-5 consult turn reading a memory file the runtime offered no folder for is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: `cat ${AUTO_MEMORY_FIXTURE.index}`,
  },
  {
    name: "#698/AC-2 resumed answer rejects legacy memory writes",
    accepted: true,
    interaction: "status",
    decision: "answer",
    guarded: true,
    memory: true,
  },
  {
    name: "coordinator file change under a consult decision",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
  },
  {
    name: "coordinator shell command after coordination",
    accepted: false,
    workMessage: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    command: "pnpm test",
  },
  {
    name: "#478/AC-7 consult turn running a read-only gh lookup is accepted",
    accepted: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: "gh issue list -R o/r",
  },
  {
    name: "#478/AC-7 consult turn running git status is accepted",
    accepted: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: "git status",
  },
  {
    name: "#478/AC-7 consult turn running gh issue create is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: "gh issue create -R o/r",
  },
  {
    name: "#478/AC-7 consult turn running gh api POST is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: "gh api -X POST repos/o/r/issues",
  },
  {
    name: "#478/AC-7 consult turn running ls redirected to a file is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: "ls > file",
  },
  {
    name: "#478/AC-7 consult turn running find -exec rm is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: "find . -exec rm {} \\;",
  },
  {
    name: "#478/AC-7 blocked turn running a read-only gh lookup is accepted",
    accepted: true,
    interaction: "status",
    decision: "blocked",
    activity: true,
    command: "gh issue list -R o/r",
  },
  {
    name: "#478/AC-7 blocked turn running git status is accepted",
    accepted: true,
    interaction: "status",
    decision: "blocked",
    activity: true,
    command: "git status",
  },
  {
    name: "#478/AC-7 blocked turn running gh issue create is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "blocked",
    activity: true,
    command: "gh issue create -R o/r",
  },
  {
    name: "#478/AC-7 blocked turn running gh api POST is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "blocked",
    activity: true,
    command: "gh api -X POST repos/o/r/issues",
  },
  {
    name: "#478/AC-7 blocked turn running ls redirected to a file is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "blocked",
    activity: true,
    command: "ls > file",
  },
  {
    name: "#478/AC-7 blocked turn running find -exec rm is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "blocked",
    activity: true,
    command: "find . -exec rm {} \\;",
  },
  {
    name: "#478/AC-7 coordination turn running a read-only gh lookup is accepted",
    accepted: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    command: "gh issue list -R o/r",
  },
  {
    name: "#478/AC-7 coordination turn running git status is accepted",
    accepted: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    command: "git status",
  },
  {
    name: "#478/AC-7 coordination turn running gh issue create is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    command: "gh issue create -R o/r",
  },
  {
    name: "#478/AC-7 coordination turn running gh api POST is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    command: "gh api -X POST repos/o/r/issues",
  },
  {
    name: "#478/AC-7 coordination turn running ls redirected to a file is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    command: "ls > file",
  },
  {
    name: "#478/AC-7 coordination turn running find -exec rm is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    command: "find . -exec rm {} \\;",
  },
  {
    name: "#478/AC-5 consult turn running a file search is accepted",
    accepted: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    fileSearch: true,
  },
  {
    name: "coordination allows waiting on a thread",
    accepted: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    toolName: "mcp__ahrena-code__ahrena_thread_wait",
  },
  {
    name: "coordination allows messaging the user",
    accepted: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    toolName: "mcp__ahrena-code__send_to_user",
  },
  {
    name: "coordination allows task control",
    accepted: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    toolName: "mcp__ahrena-code__task_status",
  },
  {
    name: "coordination rejects domain tools",
    accepted: false,
    workMessage: true,
    interaction: "status",
    resolution: "coordination",
    activity: true,
    toolName: "mcp__slack__create_channel",
  },
  {
    name: "#694/AC-1 consult turn that read a connector is accepted (run 1184)",
    accepted: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    toolName: "mcp__claude_ai_Slack__slack_read_thread",
  },
  {
    name: "#694/AC-2 consult turn that also had a command refused is accepted (run 1183)",
    accepted: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    toolName: "mcp__claude_ai_Slack__slack_read_thread",
    refusedCommand: "gh run list -R o/r; gh release list -R o/r",
  },
  {
    name: "#694/AC-3 consult turn that sent through a connector is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    toolName: "mcp__claude_ai_Slack__slack_send_message",
  },
  {
    name: "#694/AC-2 consult turn whose command ran, failed and printed the refusal is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    command: "pnpm test",
    failedOutput: AUTO_RESTRICTED_WRITE_REFUSAL,
  },
  {
    name: "#701/AC-1 consult turn that read a file of its checkout is accepted",
    accepted: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    itemDriver: "claudeAgent",
    toolName: "Read",
    toolInput: { file_path: "src/ahrena/autoOutcome.ts" },
  },
  {
    name: "#701/AC-1 consult turn that read a secret file is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    itemDriver: "claudeAgent",
    toolName: "Read",
    toolInput: { file_path: ".env" },
  },
  {
    name: "#701/AC-2 Codex consult turn that read a connector is accepted",
    accepted: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    toolName: "slack.slack_read_thread",
    connector: "slack",
  },
  {
    name: "#701/AC-2 Codex consult turn that sent through a connector is rejected as specialist work",
    accepted: false,
    workMessage: true,
    interaction: "status",
    decision: "consult",
    activity: true,
    toolName: "slack.slack_send_message",
    connector: "slack",
  },
  {
    name: "#606/AC-3 resumed answer turn that records a requested send reaches only the user's threads",
    accepted: true,
    interaction: "status",
    decision: "answer",
    guarded: true,
    requestedThreadSend: true,
  },
  {
    name: "#662 resumed answer turn may delegate on this machine by its environment id",
    accepted: true,
    interaction: "status",
    decision: "answer",
    guarded: true,
    activity: true,
    toolName: "mcp__ahrena-code__delegate_task",
    localTarget: true,
  },
  {
    name: "#860/AC-1 resumed answer turn may delegate to a linked environment",
    accepted: true,
    interaction: "status",
    decision: "answer",
    guarded: true,
    activity: true,
    toolName: "mcp__ahrena-code__delegate_task",
    linkedTarget: true,
  },
  { name: "observed result", accepted: true, interaction: "result" },
  {
    name: "restart of completion wake",
    accepted: true,
    historical: true,
    restart: true,
    completion: true,
  },
  { name: "restart without current handoff", accepted: false, historical: true, restart: true },
  { name: "restart of accepted followup", accepted: true, interaction: "followup", restart: true },
] as const)("Auto validates specialist handoff: $name", (scenario) =>
  Effect.gen(function* () {
    const { accepted } = scenario;
    const interaction = "interaction" in scenario ? scenario.interaction : undefined;
    const restart = "restart" in scenario;
    const historical = "historical" in scenario || interaction !== undefined;
    const state = yield* Ref.make(emptyState);
    const autoEvidenceReadFailure = yield* Ref.make(false);
    const resumed = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterResumeTurnInput>>(
      [],
    );
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      if ("linkedTarget" in scenario) {
        yield* linkEnvironment("environment-linked", "2999-01-01T00:00:00.000Z");
        yield* linkEnvironment("environment-expired", "1961-01-01T00:00:00.000Z");
      }
      const threadId = ThreadId.make(`auto-policy-${accepted}`);
      const messageId = MessageId.make(`auto-policy-message-${accepted}`);
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      yield* eventSink.write({
        events: [
          {
            ...created,
            payload: {
              ...created.payload,
              agentSelection: DEFAULT_FRAMEWORK_AGENT,
              autoState:
                accepted || historical
                  ? {
                      activeAgent: ATHENA_FRAMEWORK_AGENT,
                      sourceMessageId: historical ? MessageId.make("previous-request") : messageId,
                      handoffs: 1,
                    }
                  : null,
            },
          },
        ],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const subscriber = yield* runtime.subscribeEvents!();
      const terminal = yield* subscriber.events.pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.runHead,
        Effect.forkScoped,
      );
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
        nativeThreadId: `native-${threadId}`,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const sourceRunId = idAllocator.derive.run({ threadId, ordinal: 2 });
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: {
              id: restart ? sourceRunId : runId,
              threadId,
              ordinal: restart ? 2 : 1,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              providerThreadId: providerThread.id,
              userMessageId: restart ? MessageId.make("restart-source-message") : messageId,
              rootNodeId: "preparation" in scenario ? NodeId.make("preparation-root") : null,
              activeAttemptId: null,
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
              ...(interaction === undefined
                ? {}
                : {
                    autoSpecialistInteraction: {
                      taskId: NodeId.make("accepted-task"),
                      kind: interaction,
                      ...("preparation" in scenario || "decision" in scenario
                        ? {
                            runtimeDecision: {
                              requestId: messageId,
                              action:
                                "decision" in scenario ? scenario.decision : ("consult" as const),
                              context: "Runtime consulted the task state.",
                              ...("requestedThreadSend" in scenario
                                ? { requestedThreadSend: true as const }
                                : {}),
                            },
                          }
                        : {}),
                      ...("pending" in scenario ? { workPending: true as const } : {}),
                      ...("resolution" in scenario ? { resolution: scenario.resolution } : {}),
                    },
                  }),
            },
          },
        ],
      });
      if ("completion" in scenario)
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "message.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: MessageId.make("restart-source-message"),
                threadId,
                runId: sourceRunId,
                nodeId: null,
                role: "user",
                text: "Specialist result",
                attachments: [],
                streaming: false,
                createdBy: "agent",
                creationSource: "server",
                createdAt: now,
                updatedAt: now,
                delegatedCompletion: {
                  parentRunId: sourceRunId,
                  generation: 1,
                  taskIds: [NodeId.make("accepted-task")],
                },
              },
            },
          ],
        });
      if ("activity" in scenario || "preparation" in scenario) {
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                id:
                  "preparation" in scenario && !("forged" in scenario)
                    ? idAllocator.derive.turnItemFromProviderItem({
                        driver: CODEX_DRIVER,
                        nativeItemId: `workspace-preparation:${runId}`,
                      })
                    : TurnItemId.make("unaccepted-work-action"),
                threadId,
                runId,
                nodeId: "preparation" in scenario ? NodeId.make("preparation-root") : null,
                providerThreadId: providerThread.id,
                providerTurnId: null,
                // The coordinator's provider stamps a native reference; the server's own items have none.
                nativeItemRef:
                  "activity" in scenario || "forged" in scenario
                    ? {
                        driver:
                          "itemDriver" in scenario
                            ? ProviderDriverKind.make(scenario.itemDriver)
                            : CODEX_DRIVER,
                        nativeId: "native-action",
                        strength: "strong" as const,
                      }
                    : null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                ...("preparation" in scenario
                  ? {
                      type: "command_execution" as const,
                      input: "Preparing workspace",
                      title: "Workspace ready",
                      workspacePreparation: scenario.preparation,
                      exitCode: 0,
                    }
                  : "toolName" in scenario
                    ? {
                        type: "dynamic_tool" as const,
                        toolName: scenario.toolName,
                        input:
                          "localTarget" in scenario
                            ? LOCAL_TARGET
                            : "linkedTarget" in scenario
                              ? LINKED_TARGET
                              : "toolInput" in scenario
                                ? scenario.toolInput
                                : {},
                        ...("connector" in scenario
                          ? {
                              toolSource: {
                                key: `mcp:${scenario.connector}`,
                                name: scenario.connector,
                                kind: "integration" as const,
                              },
                            }
                          : {}),
                      }
                    : "command" in scenario
                      ? {
                          type: "command_execution" as const,
                          input: scenario.command,
                          ...("failedOutput" in scenario
                            ? {
                                status: "failed" as const,
                                output: scenario.failedOutput,
                                exitCode: 1,
                              }
                            : { exitCode: 0 }),
                        }
                      : "fileSearch" in scenario
                        ? { type: "file_search" as const, query: "billing" }
                        : { type: "file_change" as const, fileName: "billing.ts" }),
              },
            },
          ],
        });
      }
      if ("refusedCommand" in scenario) {
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("refused-action"),
                threadId,
                runId,
                nodeId: null,
                providerThreadId: providerThread.id,
                providerTurnId: null,
                nativeItemRef: {
                  driver: CODEX_DRIVER,
                  nativeId: "refused-action",
                  strength: "strong",
                },
                parentItemId: null,
                ordinal: 2,
                status: "failed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "command_execution",
                input: scenario.refusedCommand,
                toolNonExecutionKind: AUTO_GUARD_REFUSED_KIND,
              },
            },
          ],
        });
      }
      if ("work" in scenario) {
        for (const role of ["user", "assistant"] as const) {
          yield* eventSink.write({
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId }),
                type: "message.updated",
                threadId,
                occurredAt: now,
                payload: {
                  id: role === "user" ? messageId : MessageId.make("unrelated-work-answer"),
                  threadId,
                  runId,
                  nodeId: null,
                  role,
                  text:
                    role === "user"
                      ? "Implement a new billing module, unrelated to the active investigation."
                      : "I implemented the new billing module myself and finished the request.",
                  attachments: [],
                  streaming: false,
                  createdBy: role === "user" ? "user" : "agent",
                  creationSource: "server",
                  createdAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
        }
      }
      const resumeExit = yield* Effect.exit(
        runtime.resumeTurn!({
          appThread: yield* projections.getThread(threadId),
          threadId,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId }),
          providerThread,
          modelSelection,
          runtimePolicy,
          messageId,
          ...(restart ? { restartContinuationOfRunId: sourceRunId } : {}),
        }),
      );
      if ("unenforced" in scenario) {
        // Fail closed: the turn is refused before the adapter sees it, and the caller learns no more.
        assert.isTrue(Exit.isFailure(resumeExit));
        assert.deepEqual(yield* Ref.get(resumed), []);
        assert.include(JSON.stringify(resumeExit), AUTO_ANSWER_GUARD_UNENFORCED);
        return;
      }
      assert.isTrue(Exit.isSuccess(resumeExit));
      // Every Auto turn carries the web checks, fed by the person's messages.
      const web = (yield* Ref.get(resumed))[0];
      assert.isDefined(web?.autoToolObserver);
      const opens = () =>
        Effect.promise(() =>
          web!.autoAnswerGuard!("Agent", {
            subagent_type: "web-fetch",
            prompt: "https://example.com/given",
          }),
        );
      // An answer turn refuses the agent itself; every other turn kind reaches the web checks.
      const before = yield* opens();
      assert.isString(before);
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "message.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: MessageId.make("person-link"),
              threadId,
              runId: null,
              nodeId: null,
              role: "user",
              text: "open https://example.com/given",
              attachments: [],
              streaming: false,
              createdBy: "user",
              creationSource: "web",
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      const after = yield* opens();
      if (typeof before === "string" && before.includes("not an address")) assert.isNull(after);
      else assert.strictEqual(after, before);
      if ("requestedThreadSend" in scenario) {
        const seeded = {
          sibling: {},
          "full-access-link": {
            linkOrigin: { sessionId: "peer", label: "Peer", access: "full-access" as const },
          },
          "fenced-link": { linkOrigin: { sessionId: "peer", label: "Peer" } },
          deleted: { deletedAt: now },
        };
        for (const [id, fields] of Object.entries(seeded)) {
          const other = yield* makeThreadCreatedEvent({
            idAllocator,
            threadId: ThreadId.make(id),
            now,
          });
          yield* eventSink.write({
            events: [{ ...other, payload: { ...other.payload, ...fields } }],
          });
        }
        const guard = (yield* Ref.get(resumed))[0]?.autoAnswerGuard;
        const reaches = (id: string) =>
          Effect.promise(() =>
            guard!("mcp__ahrena-code__ahrena_thread_send", { threadId: id }),
          ).pipe(Effect.map((verdict) => verdict === null));
        assert.deepEqual(yield* Effect.forEach([...Object.keys(seeded), "unknown"], reaches), [
          true,
          true,
          false,
          false,
          false,
        ]);
      } else if ("guarded" in scenario) {
        const guard = (yield* Ref.get(resumed))[0]?.autoAnswerGuard;
        assert.isFunction(guard);
        // The thread is not a child task of itself, so the guard reads the store and refuses.
        assert.include(
          (yield* Effect.promise(() =>
            guard!("mcp__ahrena-code__ahrena_thread_send", { threadId: String(threadId) }),
          )) ?? "",
          "delegate_task",
        );
        if ("localTarget" in scenario) {
          assert.isNull(
            yield* Effect.promise(() => guard!("mcp__ahrena-code__delegate_task", LOCAL_TARGET)),
          );
        }
        if ("linkedTarget" in scenario) {
          const delegate = (input: unknown) =>
            Effect.promise(() => guard!("mcp__ahrena-code__delegate_task", input));
          assert.isNull(yield* delegate(LINKED_TARGET));
          assert.isString(yield* delegate({ target: { environmentId: "environment-unlinked" } }));
          assert.isString(yield* delegate({ target: { environmentId: "environment-expired" } }));
        }
        if ("memory" in scenario) {
          assert.isString(
            yield* Effect.promise(() => guard!("Write", { file_path: AUTO_MEMORY_FIXTURE.index })),
          );
          assert.isString(
            yield* Effect.promise(() =>
              guard!("Edit", { file_path: AUTO_MEMORY_FIXTURE.otherIndex }),
            ),
          );
          assert.isString(
            yield* Effect.promise(() =>
              guard!("Write", { file_path: AUTO_MEMORY_FIXTURE.transcript }),
            ),
          );
        }
      }
      if ("readFailure" in scenario) yield* Ref.set(autoEvidenceReadFailure, true);
      const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(queue);
      yield* Queue.offer(queue!, {
        type: "turn.terminal",
        driver: CODEX_DRIVER,
        providerThreadId: providerThread.id,
        providerTurnId: idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: `auto-turn-${accepted}`,
        }),
        runOrdinal: 1,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      const result = yield* Fiber.join(terminal);
      assert.isTrue(Option.isSome(result));
      if (Option.isSome(result)) {
        assert.equal(result.value.status, accepted ? "completed" : "failed");
        if (result.value.status === "failed") {
          assert.equal(
            result.value.failure.code,
            "readFailure" in scenario
              ? "ahrena_coordination_unavailable"
              : "ahrena_specialist_required",
          );
          assert.equal(
            result.value.failure.message === AUTO_SPECIALIST_WORK_FAILURE_MESSAGE,
            "workMessage" in scenario,
          );
          if ("workMessage" in scenario) {
            assert.notInclude(result.value.failure.message, "remains unresolved");
            assert.include(result.value.failure.message, "already exist");
            assert.include(result.value.failure.message, "before the request is repeated");
          }
        }
      }
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          autoEvidenceReadFailure,
          resumed,
          ...("linkedTarget" in scenario ? { exposeDatabase: true } : {}),
          ...("localTarget" in scenario || "linkedTarget" in scenario
            ? {
                environmentIdentityLayer: Layer.succeed(
                  ServerEnvironment.ServerEnvironmentIdentity,
                  fakeEnvironment,
                ),
              }
            : {}),
          ...("unenforced" in scenario ? { enforcesAutoAnswerGuard: false } : {}),
        }),
      ),
    );
  }),
);

it.effect.each([
  { enforced: false, answer: false, lookup: "specialist" },
  { enforced: false, answer: false, lookup: "delegated-specialist" },
  { enforced: true, answer: false, lookup: "protected-specialist" },
  { enforced: false, answer: false, lookup: "shared" },
  { enforced: true, answer: false, lookup: "shared" },
  { enforced: false, answer: true, lookup: "shared" },
  { enforced: true, answer: false, lookup: "disabled" },
  { enforced: false, answer: false, lookup: "starting" },
  { enforced: false, answer: false, lookup: "aba" },
  { enforced: false, answer: false, lookup: "status-change" },
  { enforced: false, answer: false, lookup: "other-driver" },
  { enforced: false, answer: false, lookup: "inconsistent" },
  { enforced: false, answer: true, lookup: "pages" },
  { enforced: true, answer: true, lookup: "pages" },
  { enforced: false, answer: false, lookup: "pages" },
  { enforced: true, answer: false, lookup: "empty" },
  { enforced: true, answer: false, lookup: "failure" },
  { enforced: true, answer: false, lookup: "offline" },
  { enforced: true, answer: false, lookup: "timeout" },
  { enforced: true, answer: false, lookup: "delivery-timeout" },
  { enforced: true, answer: false, lookup: "pages" },
])(
  "#777/AC-2 #777/AC-3 #430/AC-7 #430/AC-8 #698/AC-1 #232/AC-1 #650/AC-1 #1268/AC-1 #1268/AC-2 Auto checks memory and fetches (enforced: $enforced, answer: $answer, lookup: $lookup)",
  ({ enforced: firstGuard, answer, lookup }) => {
    const shared = [
      "shared",
      "specialist",
      "delegated-specialist",
      "aba",
      "starting",
      "status-change",
      "other-driver",
      "inconsistent",
    ].includes(lookup);
    const share = !answer && (lookup === "pages" || lookup === "shared");
    const page = {
      path: lookup === "specialist" ? "notes/approved.md" : "learnings/a.md",
      body: "private orchard instructions",
    };
    const runTurn = Effect.fnUntraced(function* (followUp: boolean) {
      const enforced = followUp ? !firstGuard : firstGuard;
      const driver =
        lookup === "other-driver"
          ? ProviderDriverKind.make("cursor")
          : enforced
            ? CLAUDE_DRIVER
            : CODEX_DRIVER;
      const state = yield* Ref.make(emptyState);
      const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
      const calls: string[] = [];
      const querying = yield* Deferred.make<void>();
      const delivering = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let readConfirmed = false;

      const correction = answer && !enforced && lookup === "shared";
      const text = correction
        ? "Correction: the orchard ships on Fridays"
        : answer
          ? "What does https://example.com/given say?"
          : share && !followUp
            ? lookup === "shared"
              ? "Lembra que todos os nossos projetos utilizam TypeScript e Effect"
              : "Guarda como uma decisão de arquitetura desse projeto que toda comunicação entre serviços deve utilizar eventos"
            : "What was decided?";
      const status = {
        ...(shared
          ? { mode: "shared" as const }
          : lookup === "disabled"
            ? { mode: "disabled" as const }
            : {}),
        enabled: lookup !== "disabled" && lookup !== "inconsistent",
        state: lookup === "starting" ? "starting" : "ready",
        reason: null,
        restartCount: 0,
      } as const;
      let replaced = false;
      const ready = Effect.sync(() => {
        if (lookup === "status-change") replaced = true;
        return status;
      });
      const instance: Memory.Instance = {
        instanceId: "fixture",
        sendHookBatch: () => Effect.fail("unavailable" as const),
        callTool: (name, args) =>
          Effect.gen(function* () {
            calls.push(name);
            if (name === "memory_write_page") {
              page.path = String(args.path);
              page.body = String(args.body);

              return {
                content: [
                  { type: "text", text: JSON.stringify({ path: page.path, page_id: "new" }) },
                ],
              };
            }
            if (name === "memory_query" && lookup === "timeout") {
              yield* Deferred.succeed(querying, undefined);
              return yield* Effect.never;
            }
            if (name === "memory_query" && lookup === "failure")
              return yield* Effect.die("private failure");

            if (lookup === "aba" && name === "memory_read_page") replaced = true;
            const data =
              name === "memory_query"
                ? {
                    // The page is a project page; the global layer has nothing to add.
                    hits:
                      lookup === "empty" || JSON.stringify(args.scopes).includes('"global"')
                        ? []
                        : Array.from({ length: 4 }, () => ({
                            path: page.path,
                            snippet: "orchard",
                          })),
                  }
                : page;
            return { content: [{ type: "text", text: JSON.stringify(data) }] };
          }),
      };
      const replacement = { ...instance };
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`auto-answer-${driver}`);
        const messageId = MessageId.make("auto-answer-unenforced-start-message");
        const created = yield* makeThreadCreatedEvent({
          idAllocator,
          threadId,
          now,
          projectId: ProjectId.make("auto-memory"),
          ...(lookup === "delegated-specialist" ? { delegatedBy: ThreadId.make("parent") } : {}),
        });
        yield* eventSink.write({
          events: [
            {
              ...created,
              payload: {
                ...created.payload,
                agentSelection: lookup.endsWith("specialist")
                  ? ATHENA_FRAMEWORK_AGENT
                  : DEFAULT_FRAMEWORK_AGENT,
              },
            },
          ],
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
          nativeThreadId: `native-${threadId}`,
        });
        const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "run.created",
              threadId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId,
                ordinal: 1,
                providerInstanceId: modelSelection.instanceId,
                modelSelection,
                providerThreadId: providerThread.id,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId: null,
                status: "running",
                requestedAt: now,
                startedAt: now,
                completedAt: null,
                checkpointId: null,
                contextHandoffId: null,
                autoSpecialistInteraction: answer
                  ? {
                      taskId: NodeId.make("accepted-task"),
                      kind: "status",
                      runtimeDecision: {
                        requestId: messageId,
                        action: "answer" as const,
                        context: "Runtime consulted the task state.",
                      },
                    }
                  : undefined,
              },
            },
          ],
        });
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "message.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: messageId,
                threadId,
                runId,
                nodeId: null,
                role: "user",
                text,
                attachments: [],
                streaming: false,
                createdBy: "user",
                creationSource: lookup === "shared" ? "mobile" : "web",
                createdAt: now,
                updatedAt: now,
              },
            },
          ],
        });
        const starting = yield* Effect.exit(
          runtime.startTurn({
            appThread: yield* projections.getThread(threadId),
            threadId,
            runId,
            runOrdinal: 1,
            providerTurnOrdinal: 1,
            attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
            rootNodeId: idAllocator.derive.rootNode({ runId }),
            providerThread,
            message: {
              createdBy: "user",
              creationSource: "web",
              messageId,
              text,
              attachments: [],
            },
            modelSelection,
            runtimePolicy: lookup === "other-driver" ? unguardedRuntimePolicy : runtimePolicy,
          }),
        ).pipe(Effect.forkChild);
        if (lookup === "timeout") {
          yield* Deferred.await(querying);
          yield* TestClock.adjust("1500 millis");
        }
        if (lookup === "delivery-timeout") {
          yield* Deferred.await(delivering);
          yield* TestClock.adjust("1500 millis");
          const beforeRelease = yield* Ref.get(started);
          yield* Deferred.succeed(release, undefined);
          assert.lengthOf(beforeRelease, 1);
        }
        const exit = yield* Fiber.join(starting);
        if (lookup === "delivery-timeout") assert.lengthOf(yield* Ref.get(started), 1);
        const hasPages =
          (enforced && lookup === "pages") ||
          lookup === "shared" ||
          lookup === "other-driver" ||
          lookup === "specialist" ||
          lookup === "delegated-specialist";
        assert.deepEqual(
          calls.filter((name) => name !== "memory_write_page"),
          hasPages || lookup === "aba" || lookup === "delivery-timeout"
            ? ["memory_query", "memory_query", "memory_read_page"]
            : enforced && !["offline", "disabled", "protected-specialist"].includes(lookup)
              ? lookup === "empty"
                ? ["memory_query", "memory_query"]
                : ["memory_query"]
              : [],
        );
        const proposals = Effect.gen(function* () {
          const queue = yield* manageMemory(
            {
              getInstance: Effect.succeedSome(instance),
              actor: "fixture",
              authorize: () => Effect.succeed(true),
            },
            {
              scope: { kind: "project", projectId: ProjectId.make("auto-memory") },
              action: { kind: "suggestions" },
            },
          );
          if (queue.status !== "suggestions") throw new Error("missing proposals");
          return queue;
        });
        if (!enforced && answer) {
          assert.isTrue(Exit.isFailure(exit));
          assert.include(JSON.stringify(exit), AUTO_ANSWER_GUARD_UNENFORCED);
          assert.deepEqual(yield* Ref.get(started), []);
          if (correction)
            assert.deepEqual(
              (yield* proposals).proposals.map((proposal) => proposal.body),
              [text],
            );
          return;
        }
        assert.isTrue(Exit.isSuccess(exit), JSON.stringify(exit));
        const activity = Effect.fnUntraced(function* (kind: "retrieval" | "delivery") {
          const result = yield* manageMemory(
            {
              getInstance: Effect.succeedSome(instance),
              actor: "fixture",
              authorize: () => Effect.succeed(true),
            },
            {
              scope: { kind: "project", projectId: ProjectId.make("auto-memory") },
              action: { kind },
            },
          );
          if (result.status !== "activity") throw new Error("missing memory activity");
          return result.events;
        });
        const deliveries = yield* activity("delivery");
        assert.lengthOf(deliveries, hasPages ? 1 : 0);
        if (hasPages || lookup === "delivery-timeout") {
          const retrieved = yield* activity("retrieval");
          assert.lengthOf(retrieved, 1);
          if (hasPages) assert.equal(deliveries[0]?.lookupId, retrieved[0]?.lookupId);
        }
        const startedTurn = (yield* Ref.get(started))[0]!;
        const excerpt = "private orchard instructions";
        assert.equal(startedTurn.message.text.split(excerpt).length - 1, hasPages ? 1 : 0);
        assert.equal(
          startedTurn.message.text.includes(
            "Briefly tell the user in their language that you cannot read project memory this turn.",
          ),
          !hasPages && lookup !== "empty",
        );
        if (!hasPages && lookup !== "empty")
          assert.include(
            startedTurn.message.text,
            "Continue using only the conversation. Do not reveal the internal cause, imply that saving succeeded or failed, or attempt or suggest another way to access project memory.",
          );
        assert.notInclude(startedTurn.message.text, "private failure");
        if (share && !followUp) {
          assert.notInclude(calls, "memory_write_page");
          const queue = yield* proposals;
          assert.equal(queue.proposals[0]?.body, text);
          assert.match(queue.proposals[0]?.author ?? "", /^[a-f0-9]{64}$/);
          assert.equal(queue.retention, "runtime");
        }
        if (!answer) {
          if (!enforced) assert.isUndefined(startedTurn.autoAnswerGuard);
          if (hasPages && enforced)
            assert.isString(
              yield* Effect.promise(() =>
                startedTurn.autoAnswerGuard!("WebSearch", {
                  query: excerpt,
                }),
              ),
            );
          return;
        }
        const guard = (yield* Ref.get(started))[0]?.autoAnswerGuard;
        assert.isDefined(guard);
        const fetches = (url: string) =>
          Effect.promise(() => guard!("WebFetch", { url, prompt: "summarise" }));
        assert.isNull(yield* fetches("https://example.com/given"));
        assert.include(
          (yield* fetches("https://example.com/other")) ?? "",
          "Refused (check: provenance)",
        );
        // The answer guard is inside the web checks.
        assert.isString(yield* Effect.promise(() => guard!("Task", {})));
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            started,
            serverSettingsLayer: ServerSettings.layerTest(),
            driver,
            enforcesAutoAnswerGuard: enforced,
          }).pipe(
            Layer.provide(
              Layer.succeed(ImportedMemory, {
                forSession: () =>
                  Effect.gen(function* () {
                    if (lookup === "delivery-timeout" && readConfirmed) {
                      yield* Deferred.succeed(delivering, undefined);
                      yield* Deferred.await(release);
                    }
                    if (calls.includes("memory_read_page")) readConfirmed = true;
                    return instance;
                  }),
              }),
            ),
            Layer.provide(
              Layer.succeed(Memory.OwnedMemory, {
                getInstance:
                  lookup === "offline"
                    ? Effect.succeedNone
                    : Effect.sync(() => Option.some(replaced ? replacement : instance)),
                getStatus: ready,
                getPreferences: Effect.succeed({
                  status: "unavailable" as const,
                  correlationId: "fixture",
                }),
                configure: () => Effect.succeed({ status: "denied" as const }),
                setEnabled: () => ready,
                restart: ready,
              }),
            ),
            Layer.provideMerge(
              ServerConfig.layerTest("/workspace", { prefix: "auto-answer-unenforced-" }).pipe(
                Layer.provide(NodeServices.layer),
              ),
            ),
          ),
        ),
      );
    });
    return Effect.gen(function* () {
      yield* runTurn(false);
      if (share) yield* runTurn(true);
    }).pipe(Effect.scoped);
  },
);

it.effect.each([
  { name: "#718/AC-1 an Auto thread gets the checks of a normal turn", auto: true },
  { name: "#718/AC-2 the run's answer decision applies", auto: true, answer: true },
  { name: "#718/AC-3 another agent's input is passed on unchanged", auto: false },
  { name: "#718/AC-4 runs where the guard cannot be enforced", auto: true, unenforced: true },
  {
    name: "#718/AC-4 is refused where a decision needs an unenforceable guard",
    auto: true,
    answer: true,
    unenforced: true,
  },
])("the guard is applied to compaction turns: $name", (scenario) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const resumed = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterResumeTurnInput>>(
      [],
    );
    const compacted = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("compaction-turn");
      const messageId = MessageId.make("compaction-turn-message");
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      yield* eventSink.write({
        events: [
          {
            ...created,
            payload: {
              ...created.payload,
              agentSelection: scenario.auto ? DEFAULT_FRAMEWORK_AGENT : ATHENA_FRAMEWORK_AGENT,
            },
          },
        ],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
        nativeThreadId: `native-${threadId}`,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              providerThreadId: providerThread.id,
              userMessageId: messageId,
              rootNodeId: null,
              activeAttemptId: null,
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
              ...(scenario.answer
                ? {
                    autoSpecialistInteraction: {
                      taskId: NodeId.make("accepted-task"),
                      kind: "status" as const,
                      runtimeDecision: {
                        requestId: messageId,
                        action: "answer" as const,
                        context: "Runtime consulted the task state.",
                      },
                    },
                  }
                : {}),
            },
          },
        ],
      });
      const turn = {
        appThread: yield* projections.getThread(threadId),
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread,
        modelSelection,
        runtimePolicy,
      };
      const compaction: ProviderAdapter.ProviderAdapterTurnInput = {
        ...turn,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId,
          text: "/compact",
          attachments: [],
        },
      };
      const exit = yield* Effect.exit(runtime.compactThread!(compaction));
      const received = yield* Ref.get(compacted);
      if (scenario.unenforced && scenario.answer) {
        assert.include(JSON.stringify(exit), AUTO_ANSWER_GUARD_UNENFORCED);
        assert.deepEqual(received, []);
        return;
      }
      assert.isTrue(Exit.isSuccess(exit));
      if (!scenario.auto) return assert.strictEqual(received[0], compaction);
      if (scenario.unenforced) return assert.deepEqual(received, [compaction]);

      yield* runtime.resumeTurn!({ ...turn, messageId });
      const normal = (yield* Ref.get(resumed))[0]!;
      assert.isFunction(received[0]?.autoAnswerGuard, "compaction turn has no answer guard");
      assert.isDefined(received[0]?.autoToolObserver);
      assert.equal(received[0]?.message.text, "/compact");
      const verdicts = (input: ProviderAdapter.ProviderAdapterTurnInput | typeof normal) =>
        Effect.promise(() =>
          Promise.all([
            input.autoAnswerGuard!("Agent", {
              subagent_type: "web-fetch",
              prompt: "https://example.com/given",
            }),
            input.autoAnswerGuard!("mcp__ahrena-code__ahrena_thread_send", {
              threadId: String(threadId),
            }),
          ]),
        );
      assert.isString(
        yield* Effect.promise(() =>
          received[0]!.autoAnswerGuard!("Read", { file_path: AUTO_MEMORY_FIXTURE.index }),
        ),
      );
      const compactionVerdicts = yield* verdicts(received[0]!);
      assert.deepEqual(compactionVerdicts, yield* verdicts(normal));
      assert.isString(compactionVerdicts[0]);
      if (scenario.answer) assert.include(compactionVerdicts[1] ?? "", "delegate_task");
      else assert.isNull(compactionVerdicts[1]);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          resumed,
          compacted,
          ...(scenario.unenforced ? { enforcesAutoAnswerGuard: false } : {}),
        }),
      ),
    );
  }),
);

it.effect.each([
  { name: "a delegated completion wake", wake: true },
  { name: "another agent's message", wake: false },
])("#865/AC-5 puts the following-up skill on $name", ({ wake }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("wake-turn");
      const messageId = MessageId.make("wake-turn-message");
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      yield* eventSink.write({
        events: [
          {
            ...created,
            payload: { ...created.payload, agentSelection: DEFAULT_FRAMEWORK_AGENT },
          },
        ],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
        nativeThreadId: `native-${threadId}`,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const message = {
        createdBy: "agent" as const,
        creationSource: "server" as const,
        messageId,
        text: "Delegated work finished.",
        attachments: [],
      };
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "message.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: messageId,
              threadId,
              runId,
              nodeId: null,
              role: "user",
              text: message.text,
              attachments: [],
              streaming: false,
              createdBy: message.createdBy,
              creationSource: message.creationSource,
              createdAt: now,
              updatedAt: now,
              ...(wake
                ? { delegatedCompletion: { parentRunId: runId, generation: 1, taskIds: [] } }
                : {}),
            },
          },
        ],
      });
      yield* runtime.startTurn({
        appThread: yield* projections.getThread(threadId),
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread,
        message,
        modelSelection,
        runtimePolicy,
      });
      const sent = JSON.stringify((yield* Ref.get(started))[0]);
      assert.strictEqual(sent.includes("# Following a task to its end"), wake);
    }).pipe(
      Effect.provide(
        layerTest({ state, started }).pipe(
          Layer.provideMerge(
            ServerConfig.layerTest("/workspace", { prefix: "wake-turn-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
        ),
      ),
    );
  }),
);

// A turn whose guard the adapter loads during its own setup reads `undefined` until then.
const PROTECTED_GUARD_CASES = [
  { name: "an enforced guard", driver: CODEX_DRIVER, guard: "enforced", refused: false },
  { name: "a guard not loaded yet", driver: CODEX_DRIVER, guard: undefined, refused: false },
  { name: "a missing guard", driver: CODEX_DRIVER, guard: "missing", refused: true },
  {
    name: "an unsupported provider",
    driver: ProviderDriverKind.make("cursor"),
    guard: undefined,
    refused: true,
  },
] as const;

it.effect.each(PROTECTED_GUARD_CASES)(
  "#1062/AC-1 a full-access turn with $name is refused: $refused",
  (scenario) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
      const guard: { current: "enforced" | "missing" | undefined } = { current: scenario.guard };
      yield* Effect.gen(function* () {
        const turn = yield* openGuardedTurn();
        const exit = yield* Effect.exit(turn.start("full-access"));
        if (scenario.refused) {
          assert.include(JSON.stringify(exit), PROTECTED_TARGET_GUARD_UNENFORCED);
          assert.deepEqual(yield* Ref.get(started), []);
        } else {
          assert.isTrue(Exit.isSuccess(exit));
          assert.lengthOf(yield* Ref.get(started), 1);
        }
        // Approval-required needs no guard on any provider.
        assert.isTrue(Exit.isSuccess(yield* Effect.exit(turn.start("approval-required"))));
      }).pipe(
        Effect.provide(
          layerTest({ state, started, driver: scenario.driver, protectedTargetGuard: guard }),
        ),
      );
    }),
);

it.effect("#1062/AC-3 full access follows the guard status read on each turn", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    const guard: { current: "enforced" | "missing" | undefined } = { current: "missing" };
    yield* Effect.gen(function* () {
      const turn = yield* openGuardedTurn();
      const refused = (exit: Exit.Exit<unknown, unknown>) =>
        JSON.stringify(exit).includes(PROTECTED_TARGET_GUARD_UNENFORCED);
      assert.isTrue(refused(yield* Effect.exit(turn.start("full-access"))));
      guard.current = "enforced";
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(turn.start("full-access"))));
      guard.current = "missing";
      assert.isTrue(refused(yield* Effect.exit(turn.start("full-access"))));
      assert.lengthOf(yield* Ref.get(started), 1);
    }).pipe(Effect.provide(layerTest({ state, started, protectedTargetGuard: guard })));
  }),
);

// Opens a session and starts numbered turns on one thread, each in the runtime mode given.
const openGuardedTurn = Effect.fnUntraced(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make("thread-protected-guard-full-access");
  const providerSessionId = idAllocator.derive.providerSession({
    providerInstanceId: modelSelection.instanceId,
  });
  yield* eventSink.write({
    events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
  });
  const runtime = yield* manager.open({
    threadId,
    providerSessionId,
    modelSelection,
    runtimePolicy,
  });
  const providerThread = makeProviderThread({
    idAllocator,
    threadId,
    providerSessionId,
    now,
    nativeThreadId: `native-${threadId}`,
  });
  let ordinal = 0;
  return {
    start: (runtimeMode: "full-access" | "approval-required") =>
      Effect.gen(function* () {
        ordinal += 1;
        const runId = idAllocator.derive.run({ threadId, ordinal });
        return yield* runtime.startTurn({
          appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
          threadId,
          runId,
          runOrdinal: ordinal,
          providerTurnOrdinal: ordinal,
          attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId }),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make(`message-protected-guard-${ordinal}`),
            text: "Run the checks.",
            attachments: [],
          },
          modelSelection,
          runtimePolicy: { ...runtimePolicy, runtimeMode },
        });
      }),
  };
});

it.effect("#818/AC-8 hands every started and resumed turn the native spawn guard", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    const resumed = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterResumeTurnInput>>(
      [],
    );
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("native-spawn-guard");
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      yield* eventSink.write({
        events: [
          {
            ...created,
            payload: { ...created.payload, agentSelection: ATHENA_FRAMEWORK_AGENT },
          },
        ],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const messageId = MessageId.make("native-spawn-guard-message");
      const turn = {
        appThread: yield* projections.getThread(threadId),
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread: makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
          nativeThreadId: `native-${threadId}`,
        }),
        modelSelection,
        runtimePolicy,
      };
      yield* runtime.startTurn({
        ...turn,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId,
          text: "Deliver it",
          attachments: [],
        },
      });
      yield* runtime.resumeTurn!({ ...turn, messageId });
      for (const handed of [(yield* Ref.get(started))[0]!, (yield* Ref.get(resumed))[0]!]) {
        const decision = yield* Effect.promise(() =>
          handed.nativeSpawnGuard!({ agentType: "athena", task: "Plan it" }),
        );
        assert.deepEqual(decision, {
          allowed: false,
          reason: "self-delegation: athena never starts another athena; do the work in this thread",
        });
      }
    }).pipe(
      Effect.provide(
        layerTest({ state, started, resumed }).pipe(
          Layer.provideMerge(
            ServerConfig.layerTest("/workspace", { prefix: "native-spawn-guard-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
        ),
      ),
    );
  }),
);

it.effect.each([
  ["a role-less thread an Athena opened", true],
  ["a role-less thread the operator opened", false],
] as const)("#818/AC-8 tells every turn of %s whether it inherits a role", ([, opened]) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    const resumed = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterResumeTurnInput>>(
      [],
    );
    const compacted = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const openerId = ThreadId.make("inherited-role-opener");
      const threadId = ThreadId.make("inherited-role-child");
      const opener = yield* makeThreadCreatedEvent({ idAllocator, threadId: openerId, now });
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      yield* eventSink.write({
        events: [
          { ...opener, payload: { ...opener.payload, agentSelection: ATHENA_FRAMEWORK_AGENT } },
          opened
            ? {
                ...created,
                payload: {
                  ...created.payload,
                  lineage: {
                    ...created.payload.lineage,
                    parentThreadId: openerId,
                    relationshipToParent: "subagent",
                  },
                },
              }
            : created,
        ],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const messageId = MessageId.make("inherited-role-message");
      const turn = {
        appThread: yield* projections.getThread(threadId),
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread: makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
          nativeThreadId: `native-${threadId}`,
        }),
        modelSelection,
        runtimePolicy,
      };
      const message = {
        createdBy: "user" as const,
        creationSource: "web" as const,
        messageId,
        text: "Deliver it",
        attachments: [],
      };
      yield* runtime.startTurn({ ...turn, message });
      yield* runtime.resumeTurn!({ ...turn, messageId });
      yield* runtime.compactThread!({ ...turn, message: { ...message, text: "/compact" } });
      const handed = [
        (yield* Ref.get(started))[0]!,
        (yield* Ref.get(resumed))[0]!,
        (yield* Ref.get(compacted))[0]!,
      ];
      assert.deepEqual(
        handed.map((input) => input.inheritsAhrenaRole === true),
        [opened, opened, opened],
      );
    }).pipe(
      Effect.provide(
        layerTest({ state, started, resumed, compacted }).pipe(
          Layer.provideMerge(
            ServerConfig.layerTest("/workspace", { prefix: "inherited-role-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
        ),
      ),
    );
  }),
);

const isEventStreamError = Schema.is(ProviderAdapter.ProviderAdapterEventStreamError);

type StreamClosure = {
  readonly manager: ProviderSessionManager.ProviderSessionManagerV2["Service"];
  readonly providerSessionId: ProviderSessionId;
  readonly threadId: ThreadId;
  readonly adapterQueue: Queue.Queue<ProviderAdapter.ProviderAdapterEvent, Cause.Done>;
  readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly now: DateTime.Utc;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
};

// Opens a session, subscribes, lets `close` end it, and returns what the subscriber saw fail.
const closedStream = <E>(
  close: (closure: StreamClosure) => Effect.Effect<unknown, E>,
  layerOptions: {
    readonly ingestFails?: boolean;
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
  } = {},
) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-stream-closed-reason");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const subscription = yield* runtime.subscribeEvents!();
      const consumer = yield* subscription.events.pipe(
        Stream.runDrain,
        Effect.exit,
        Effect.forkScoped,
      );
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      yield* close({
        manager,
        providerSessionId,
        threadId,
        adapterQueue: adapterQueue!,
        runtime,
        now,
        idAllocator,
      });
      const exit = yield* Fiber.join(consumer);
      assert.isTrue(Exit.isFailure(exit));
      return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    });
    return yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, ...layerOptions })),
    );
  });

// Each failure site tells its subscribers why the stream closed.
it.effect.each([
  {
    name: "an idle release mid-run",
    reason: "session_released_idle_timeout",
    close: ({ manager, providerSessionId }: StreamClosure) =>
      manager.release({ providerSessionId, reason: "idle_timeout" }),
  },
  {
    name: "a manual release",
    reason: "session_released_manual_shutdown",
    close: ({ manager, providerSessionId }: StreamClosure) =>
      manager.release({ providerSessionId, reason: "manual_shutdown" }),
  },
  {
    name: "a runtime-error release",
    reason: "session_released_runtime_error",
    close: ({ manager, providerSessionId }: StreamClosure) =>
      manager.release({ providerSessionId, reason: "runtime_error" }),
  },
  {
    name: "a thread detach",
    reason: "session_detached",
    close: ({ manager, providerSessionId, threadId }: StreamClosure) =>
      manager.detach({ providerSessionId, threadId, detail: "Thread settled." }),
    // A shared runtime outlives one thread, so only an exclusive session closes on detach.
    layerOptions: { capabilities: ExclusiveCapabilities },
  },
  {
    name: "a native stream that ends with no error",
    reason: "stream_ended_unexpectedly",
    close: ({ adapterQueue }: StreamClosure) => Queue.end(adapterQueue),
  },
] as const)("#485/AC-3 $name closes the stream as $reason", (site) =>
  Effect.gen(function* () {
    const { close, reason } = site;
    const failure = yield* closedStream(
      close,
      "layerOptions" in site ? site.layerOptions : undefined,
    );
    assert.isTrue(isEventStreamError(failure));
    assert.equal(isEventStreamError(failure) ? failure.reason : undefined, reason);
    assert.equal(makeProviderFailure({ cause: failure }).code, reason);
  }),
);

it.effect("#485/AC-3 an event that fails to ingest closes the stream as event_ingest_failed", () =>
  Effect.gen(function* () {
    const failure = yield* closedStream(
      ({ adapterQueue, runtime, threadId, now, idAllocator }) =>
        Queue.offer(adapterQueue, {
          type: "provider_thread.updated",
          driver: CODEX_DRIVER,
          sessionScoped: true,
          providerThread: makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId: runtime.providerSessionId,
            now,
          }),
        }),
      { ingestFails: true },
    );
    assert.isTrue(isEventStreamError(failure));
    assert.equal(isEventStreamError(failure) ? failure.reason : undefined, "event_ingest_failed");
    const mapped = makeProviderFailure({ cause: failure });
    assert.equal(mapped.code, "event_ingest_failed");
    assert.notInclude(mapped.message, "ingest-secret");
  }),
);

/** A sentence only Apollo's pinned source carries, so the role is its own instructions. */
const APOLLO_BODY = "You are the backend executor. You take one backend plan and write it yourself";

it.effect.each([
  { name: "#794/AC-1 an adapter without its own channel gets it in the turn text", native: false },
  { name: "#794/AC-1 an adapter with its own channel gets it beside the text", native: true },
])("hands the selected agent's canonical instructions to the adapter: $name", ({ native }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    const resumed = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterResumeTurnInput>>(
      [],
    );
    const compacted = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`framework-role-${native}`);
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      yield* eventSink.write({
        events: [
          {
            ...created,
            payload: {
              ...created.payload,
              agentSelection: {
                id: "ahrena-engineering-backend:apollo",
                revision: FRAMEWORK_REVISION,
              },
            },
          },
        ],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const turn = {
        appThread: yield* projections.getThread(threadId),
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread: makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
          nativeThreadId: `native-${threadId}`,
        }),
        modelSelection,
        runtimePolicy: unguardedRuntimePolicy,
      };
      const messageId = MessageId.make(`framework-role-${native}-message`);
      const message = {
        createdBy: "user" as const,
        creationSource: "web" as const,
        messageId,
        text: "Build the plan.",
        attachments: [],
      };
      yield* runtime.startTurn({ ...turn, message });
      yield* runtime.resumeTurn!({ ...turn, messageId });
      yield* runtime.compactThread!({ ...turn, message: { ...message, text: "/compact" } });
      const handed = (yield* Ref.get(started))[0]!;
      assert.include(handed.frameworkInstructions ?? "", "## Active Ahrena role: apollo");
      assert.include(handed.frameworkInstructions ?? "", FRAMEWORK_REVISION);
      assert.include(handed.frameworkInstructions ?? "", APOLLO_BODY);
      if (native) {
        assert.strictEqual(handed.message.text, autoMemoryRequest(message.text, undefined));
        assert.notInclude(handed.message.text, APOLLO_BODY);
      } else {
        assert.include(handed.message.text, APOLLO_BODY);
        assert.include(handed.message.text, "User request:\nBuild the plan.");
      }
      for (const later of [(yield* Ref.get(resumed))[0]!, (yield* Ref.get(compacted))[0]!]) {
        assert.strictEqual(
          later.frameworkInstructions,
          native ? handed.frameworkInstructions : undefined,
        );
      }
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          started,
          resumed,
          compacted,
          driver: ProviderDriverKind.make("opencode"),
          carriesFrameworkInstructions: native,
        }).pipe(
          Layer.provideMerge(
            ServerConfig.layerTest("/workspace", { prefix: "framework-role-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
        ),
      ),
    );
  }),
);

/** The decision context Auto's router writes, which restates the user's message. */
const ROUTER_RESTATEMENT = "Runtime consulted the task state for the restated request.";

it.effect.each([
  {
    name: "#794/AC-1 an adapter without its own channel keeps it in the turn text",
    driver: "opencode",
    carries: false,
    ownChannel: false,
  },
  {
    name: "#794/AC-1 an adapter with its own channel keeps it out of that channel",
    driver: "opencode",
    carries: true,
    ownChannel: true,
  },
  {
    name: "#794/AC-1 Codex keeps it out of its own channel",
    driver: "codex",
    carries: false,
    ownChannel: true,
  },
])("keeps Auto's decision note in the turn text: $name", ({ driver, carries, ownChannel }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterTurnInput>>([]);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`auto-decision-note-${driver}-${carries}`);
      const messageId = MessageId.make(`auto-decision-note-${driver}-${carries}-message`);
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      yield* eventSink.write({
        events: [
          {
            ...created,
            payload: { ...created.payload, agentSelection: DEFAULT_FRAMEWORK_AGENT },
          },
        ],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy: unguardedRuntimePolicy,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
        nativeThreadId: `native-${threadId}`,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              providerThreadId: providerThread.id,
              userMessageId: messageId,
              rootNodeId: null,
              activeAttemptId: null,
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
              autoSpecialistInteraction: {
                taskId: NodeId.make("accepted-task"),
                kind: "status" as const,
                runtimeDecision: {
                  requestId: messageId,
                  action: "answer" as const,
                  context: ROUTER_RESTATEMENT,
                },
              },
            },
          },
        ],
      });
      yield* runtime.startTurn({
        appThread: yield* projections.getThread(threadId),
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId,
          text: "How is the task going?",
          attachments: [],
        },
        modelSelection,
        runtimePolicy: unguardedRuntimePolicy,
      });
      const handed = (yield* Ref.get(started))[0]!;
      if (ownChannel) {
        assert.include(handed.frameworkInstructions ?? "", "You are Ahrena Auto");
        assert.notInclude(handed.frameworkInstructions ?? "", ROUTER_RESTATEMENT);
      }
      assert.include(handed.message.text, ROUTER_RESTATEMENT);
      assert.include(handed.message.text, "User request:\nHow is the task going?");
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          started,
          mcpConfigs,
          driver: ProviderDriverKind.make(driver),
          carriesFrameworkInstructions: carries,
        }).pipe(
          Layer.provideMerge(
            ServerConfig.layerTest("/workspace", { prefix: "auto-decision-note-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
        ),
      ),
    );
  }),
);
