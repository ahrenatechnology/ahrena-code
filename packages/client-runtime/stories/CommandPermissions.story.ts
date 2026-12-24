import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  EnvironmentId,
  ScheduledTaskId,
  ThreadId,
  WS_METHODS,
  type OwnedMemoryStatus,
  type PeerLinkSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as TestClock from "effect/testing/TestClock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as EnvironmentSupervisor from "../src/connection/supervisor.ts";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
} from "../src/connection/catalog.ts";
import { BearerConnectionTarget } from "../src/connection/model.ts";
import * as EnvironmentSessions from "../src/state/environmentSessions.ts";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { isAtomCommandOutcomeUnknown } from "../src/state/runtime.ts";
import { createServerEnvironmentAtoms, EnvironmentServers } from "../src/state/server.ts";
import { createEnvironmentSessionAtoms } from "../src/state/session.ts";
import { awaitAtomSuccess, makeAtomRuntime } from "../testkit/story/Runner.ts";
import * as Story from "../testkit/story/Story.ts";

const { Commands } = Story;
const decodeMemoryToggle = Schema.decodeUnknownEffect(Schema.Struct({ enabled: Schema.Boolean }));

const PEER_SUMMARY: PeerLinkSummary = {
  environmentId: EnvironmentId.make("peer"),
  label: "Box",
  urls: ["https://box.example.test"],
  access: "auto",
  linkedAt: DateTime.makeUnsafe("2026-10-01T12:00:00Z"),
  expiresAt: DateTime.makeUnsafe("2026-10-31T12:00:00Z"),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
};

describe("Spec: Command Permissions and Scope Enforcement", () => {
  it.effect(
    "#430/AC-6 bounds the owned memory deadline without replaying unanswered writes",
    () => {
      const writer = Commands.host("writer", { label: "Writer" });
      return Story.make({ name: "owned-memory-deadline", hosts: [writer] })(
        Commands.connect(writer),
        Commands.grant(writer, [AuthOrchestrationReadScope, AuthSettingsWriteScope]),
        Story.do("leave RPCs unanswered while the socket stays connected", (state) =>
          Effect.gen(function* () {
            const registry = state.atomRegistry;
            const runtime = yield* makeAtomRuntime(state, EnvironmentServers.layer());
            const server = createServerEnvironmentAtoms(
              runtime,
              createEnvironmentSessionAtoms(runtime),
            );
            const host = state.host(writer);
            const target = { environmentId: writer.environmentId, input: {} };
            const query = server.ownedMemoryStatus(target);
            const reading = yield* Deferred.make<void>();
            host.setRpcHandler(WS_METHODS.serverGetOwnedMemoryStatus, ({ interrupted }) =>
              Deferred.succeed(reading, undefined).pipe(
                Effect.andThen(Deferred.await(interrupted)),
              ),
            );
            yield* AtomRegistry.mount(registry, query);
            yield* Deferred.await(reading);
            yield* TestClock.adjust("5 seconds");
            const result = registry.get(query);
            expect(result._tag).toBe("Failure");
            if (result._tag === "Failure")
              expect(Option.exists(Cause.findErrorOption(result.cause), Cause.isTimeoutError)).toBe(
                true,
              );

            let reads = 0;
            host.setRpcHandler(WS_METHODS.serverGetOwnedMemoryStatus, ({ socket, request }) =>
              Effect.sync(() =>
                socket.sendExitSuccess(request.id, {
                  enabled: true,
                  state: "ready",
                  restartCount: ++reads,
                  reason: null,
                }),
              ),
            );
            for (const [tag, action, count] of [
              [
                WS_METHODS.serverRestartOwnedMemory,
                server.restartOwnedMemory.run(registry, target),
                1,
              ],
              [
                WS_METHODS.serverSetOwnedMemoryEnabled,
                server.setOwnedMemoryEnabled.run(registry, {
                  ...target,
                  input: { enabled: false },
                }),
                2,
              ],
            ] as const) {
              const sent = yield* Deferred.make<void>();
              host.setRpcHandler(tag, ({ interrupted }) =>
                Deferred.succeed(sent, undefined).pipe(Effect.andThen(Deferred.await(interrupted))),
              );
              const fiber = yield* Effect.forkChild(action);
              yield* Deferred.await(sent);
              yield* TestClock.adjust("14 seconds");
              expect(fiber.pollUnsafe()).toBeUndefined();
              yield* TestClock.adjust("1 second");
              const exit = fiber.pollUnsafe();
              expect(
                exit &&
                  Exit.isFailure(exit) &&
                  Option.exists(Cause.findErrorOption(exit.cause), Cause.isTimeoutError),
              ).toBe(true);
              if (exit && Exit.isFailure(exit)) {
                expect(isAtomCommandOutcomeUnknown(AsyncResult.failure(exit.cause))).toBe(true);
              }
              expect((yield* awaitAtomSuccess(registry, query)).restartCount).toBe(count);
              expect(host.sockets.flatMap((socket) => socket.sentRequests(tag))).toHaveLength(1);
            }
          }),
        ),
      );
    },
  );

  it.effect(
    "#430/AC-6 refreshes owned memory only on the selected host and rejects read-only writes",
    () => {
      const writer = Commands.host("writer", { label: "Writer" });
      const reader = Commands.host("reader", { label: "Reader" });
      return Story.make({ name: "owned-memory", hosts: [writer, reader] })(
        Commands.connect(writer),
        Commands.connect(reader),
        Commands.grant(writer, [AuthOrchestrationReadScope, AuthSettingsWriteScope]),
        Commands.grant(reader, [AuthOrchestrationReadScope]),
        Story.do("restart, disable, re-enable and switch to a read-only environment", (state) =>
          Effect.gen(function* () {
            const registry = state.atomRegistry;
            const runtime = yield* makeAtomRuntime(state, EnvironmentServers.layer());
            const server = createServerEnvironmentAtoms(
              runtime,
              createEnvironmentSessionAtoms(runtime),
            );
            const host = state.host(writer);
            let status: OwnedMemoryStatus = {
              enabled: true,
              state: "ready",
              restartCount: 2,
              reason: null,
            };
            host.setRpcHandler(WS_METHODS.serverGetOwnedMemoryStatus, ({ socket, request }) =>
              Effect.sync(() => socket.sendExitSuccess(request.id, status)),
            );
            host.setRpcHandler(WS_METHODS.serverRestartOwnedMemory, ({ socket, request }) =>
              Effect.sync(() => {
                status = { ...status, restartCount: status.restartCount + 1 };
                socket.sendExitSuccess(request.id, status);
              }),
            );
            host.setRpcHandler(WS_METHODS.serverSetOwnedMemoryEnabled, ({ socket, request }) =>
              Effect.gen(function* () {
                const { enabled } = yield* Effect.orDie(decodeMemoryToggle(request.payload));
                status = { ...status, enabled, state: enabled ? "ready" : "disabled" };
                socket.sendExitSuccess(request.id, status);
              }),
            );
            const target = { environmentId: writer.environmentId, input: {} };
            const query = server.ownedMemoryStatus(target);
            yield* AtomRegistry.mount(registry, query);
            expect((yield* awaitAtomSuccess(registry, query)).restartCount).toBe(2);
            yield* server.restartOwnedMemory.run(registry, target);
            expect((yield* awaitAtomSuccess(registry, query)).restartCount).toBe(3);
            for (const enabled of [false, true]) {
              yield* server.setOwnedMemoryEnabled.run(registry, { ...target, input: { enabled } });
              expect((yield* awaitAtomSuccess(registry, query)).enabled).toBe(enabled);
            }
            const environmentId = reader.environmentId;
            state
              .host(reader)
              .setRpcHandler(WS_METHODS.serverGetOwnedMemoryStatus, ({ socket, request }) =>
                Effect.sync(() =>
                  socket.sendExitSuccess(request.id, { ...status, restartCount: 9 }),
                ),
              );
            const other = server.ownedMemoryStatus({ environmentId, input: {} });
            yield* AtomRegistry.mount(registry, other);
            expect((yield* awaitAtomSuccess(registry, other)).restartCount).toBe(9);

            host.setRpcHandler(WS_METHODS.serverRestartOwnedMemory, ({ socket, request }) =>
              Effect.sync(() => {
                status = { ...status, restartCount: 4 };
                socket.sendExitInterrupt(request.id);
              }),
            );
            expect(
              Exit.isFailure(yield* Effect.exit(server.restartOwnedMemory.run(registry, target))),
            ).toBe(true);
            expect((yield* awaitAtomSuccess(registry, query)).restartCount).toBe(4);
            expect((yield* awaitAtomSuccess(registry, other)).restartCount).toBe(9);
            status = { ...status, restartCount: 5 };
            registry.refresh(query);
            expect((yield* awaitAtomSuccess(registry, query)).restartCount).toBe(5);

            for (const command of [server.restartOwnedMemory, server.setOwnedMemoryEnabled]) {
              expect(registry.get(command.permissionAtom(writer.environmentId))).toBe(true);
              expect(registry.get(command.permissionAtom(environmentId))).toBe(false);
            }
            expect(
              yield* Effect.isFailure(
                server.restartOwnedMemory.run(registry, { environmentId, input: {} }),
              ),
            ).toBe(true);
            expect(
              yield* Effect.isFailure(
                server.setOwnedMemoryEnabled.run(registry, {
                  environmentId,
                  input: { enabled: false },
                }),
              ),
            ).toBe(true);
            for (const [tag, count] of [
              [WS_METHODS.serverRestartOwnedMemory, 2],
              [WS_METHODS.serverSetOwnedMemoryEnabled, 2],
            ] as const) {
              expect(host.sockets.flatMap((socket) => socket.sentRequests(tag))).toHaveLength(
                count,
              );
              expect(
                state.host(reader).sockets.flatMap((socket) => socket.sentRequests(tag)),
              ).toHaveLength(0);
            }
          }),
        ),
      );
    },
  );

  it.effect(
    "enforces per-environment isolation, memoization, and static single- and multi-scope grants",
    () => {
      const target = Commands.host("target", { label: "Target Host" });
      const other = Commands.host("other", { label: "Other Host" });
      const staticCases = [
        { method: WS_METHODS.serverRefreshProviders, scope: AuthOrchestrationReadScope },
        { method: WS_METHODS.serverReclaimDatabaseSpace, scope: AuthEnvironmentMaintainScope },
        { method: WS_METHODS.providerMcpSignInStart, scope: AuthProvidersManageScope },
        { method: WS_METHODS.workflowsSaveDefinition, scope: AuthTerminalOperateScope },
        { method: WS_METHODS.peerLinksAnswerRequest, scope: AuthAccessWriteScope },
      ] as const;
      const secretScopes = [AuthSettingsWriteScope, AuthProvidersManageScope] as const;

      return Story.make({
        name: "permissions-static-and-multi-scope",
        hosts: [target, other],
      })(
        Commands.connect(target),
        Commands.connect(other),
        Commands.grant(target, [AuthOrchestrationOperateScope]),
        Commands.grant(other, []),

        // Per-environment isolation and referential memoization of permissionAtom.
        Commands.expectAllowed(target, WS_METHODS.scheduledTasksDelete, { memoized: true }),
        Commands.expectDenied(other, WS_METHODS.scheduledTasksDelete),

        // Representative static single-scope commands.
        ...staticCases.flatMap(({ method, scope }) => [
          Commands.grant(target, [AuthOrchestrationOperateScope]),
          Commands.expectDenied(target, method, { requiredPermission: scope }),
          Commands.grant(target, [scope]),
          Commands.expectAllowed(target, method),
          Commands.expectDenied(other, method),
          Commands.grant(target, []),
          Commands.expectDenied(target, method),
        ]),

        // Multi-scope command requires every listed grant.
        Commands.grant(target, [AuthOrchestrationOperateScope]),
        Commands.expectDenied(target, WS_METHODS.serverCheckSecretSource),
        ...secretScopes.flatMap((missing) => [
          Commands.grant(
            target,
            secretScopes.filter((scope) => scope !== missing),
          ),
          Commands.expectDenied(target, WS_METHODS.serverCheckSecretSource),
        ]),
        Commands.grant(target, secretScopes),
        Commands.expectAllowed(target, WS_METHODS.serverCheckSecretSource),
      );
    },
  );

  it.effect(
    "evaluates dynamic input scopes and distinguishes exact empty permissions from legacy fallbacks",
    () => {
      const target = Commands.host("target", { label: "Target Host" });
      const threadId = ThreadId.make("thread");
      const prepareInput = { cwd: "/repo", reference: "123", mode: "worktree", threadId };
      const stackedActions = [
        "commit",
        "push",
        "commit_push",
        "create_pr",
        "commit_push_pr",
      ] as const;

      return Story.make({ name: "permissions-dynamic-and-legacy-grants", hosts: [target] })(
        Commands.connect(target),

        Commands.grant(target, [AuthOrchestrationOperateScope]),
        Commands.expectDenied(target, WS_METHODS.vcsInit, {
          requiredPermission: AuthSourceControlWriteScope,
        }),

        Commands.grant(target, [AuthSourceControlWriteScope]),
        Commands.expectAllowed(target, WS_METHODS.vcsInit),
        Commands.expectDenied(target, WS_METHODS.gitPreparePullRequestThread, {
          input: prepareInput,
          requiredScope: AuthOrchestrationOperateScope,
        }),
        Commands.expectAllowed(target, WS_METHODS.gitPreparePullRequestThread, {
          input: { ...prepareInput, threadId: undefined },
        }),
        ...stackedActions.flatMap((action) => {
          const input = { actionId: "action", cwd: "/repo", action };
          const withThread = { ...input, threadId };
          const readsThread = action === "create_pr" || action === "commit_push_pr";
          return [
            Commands.expectAllowed(target, WS_METHODS.gitRunStackedAction, { input }),
            readsThread
              ? Commands.expectDenied(target, WS_METHODS.gitRunStackedAction, {
                  input: withThread,
                  requiredPermission: AuthOrchestrationReadScope,
                })
              : Commands.expectAllowed(target, WS_METHODS.gitRunStackedAction, {
                  input: withThread,
                }),
          ];
        }),

        Commands.grant(target, [AuthSourceControlWriteScope, AuthOrchestrationOperateScope]),
        Commands.expectAllowed(target, WS_METHODS.gitPreparePullRequestThread, {
          input: prepareInput,
        }),

        Commands.grant(target, [AuthSourceControlWriteScope, AuthOrchestrationReadScope]),
        ...stackedActions.map((action) =>
          Commands.expectAllowed(target, WS_METHODS.gitRunStackedAction, {
            input: { actionId: "action", cwd: "/repo", action, threadId },
          }),
        ),

        // Exact empty permissions deny; legacy omitted permissions and default host scopes fall back.
        Commands.setSession(target, {
          authenticated: true,
          scopes: [AuthOrchestrationOperateScope],
          permissions: [],
        }),
        Commands.expectDenied(target, WS_METHODS.vcsInit, {
          requiredPermission: AuthSourceControlWriteScope,
          requiredScope: AuthOrchestrationOperateScope,
        }),

        Commands.setSession(target, {
          authenticated: true,
          scopes: [AuthOrchestrationOperateScope],
        }),
        Commands.expectAllowed(target, WS_METHODS.vcsInit),

        Commands.setSession(target, null, { defaultScopes: [AuthOrchestrationOperateScope] }),
        Commands.expectAllowed(target, WS_METHODS.vcsInit),
      );
    },
  );

  it.effect("suspends authorize while initial /api/auth/session is still in flight", () => {
    const target = Commands.host("target", { label: "Target Host" });

    return Story.make({ name: "permissions-gated-initial-session", hosts: [target] })(
      Commands.connect(target),
      Commands.gateSession(target, [AuthOrchestrationOperateScope]),
      Commands.authorize(target, WS_METHODS.scheduledTasksDelete, "start"),
      Commands.releaseSessionGate(target),
      Commands.authorize(target, WS_METHODS.scheduledTasksDelete, "await"),
    );
  });

  it.effect(
    "denies on session HTTP failure or unauthenticated state and preserves grants while refreshing",
    () => {
      const target = Commands.host("target", { label: "Target Host" });

      return Story.make({ name: "permissions-session-lifecycle-states", hosts: [target] })(
        Commands.connect(target),

        Commands.setSession(target, { httpStatus: 500 }, { expectTag: "Failure" }),
        Commands.expectDenied(target, WS_METHODS.scheduledTasksDelete),

        Commands.setSession(
          target,
          {
            authenticated: false,
            scopes: [AuthOrchestrationOperateScope],
            permissions: [AuthOrchestrationOperateScope],
          },
          { expectTag: "Success" },
        ),
        Commands.expectDenied(target, WS_METHODS.scheduledTasksDelete),

        Commands.grant(target, [AuthOrchestrationOperateScope], { expectTag: "Success" }),
        Commands.expectAllowed(target, WS_METHODS.scheduledTasksDelete),

        Commands.gateSession(target, [AuthOrchestrationOperateScope], { refresh: true }),
        Commands.expectAllowed(target, WS_METHODS.scheduledTasksDelete),
        Commands.releaseSessionGate(target, { awaitSettled: true }),
      );
    },
  );

  it.effect("guards peerLinks link and unlink commands per environment", () => {
    const target = Commands.host("target", { label: "Target Host" });
    const other = Commands.host("other", { label: "Other Host" });
    const linkInput = {
      url: PEER_SUMMARY.urls[0]!,
      pairingCode: "test-code",
      access: PEER_SUMMARY.access,
    };

    return Story.make({ name: "permissions-peer-links-guarding", hosts: [target, other] })(
      Commands.servePeerLinks(target, PEER_SUMMARY),
      Commands.connect(target),
      Commands.connect(other),
      Commands.grant(other, [AuthAccessWriteScope]),
      Commands.grant(target, [AuthAccessReadScope]),
      Commands.expectPeerLinks(target, []),

      Commands.peerLink(
        target,
        { action: "link", input: linkInput },
        { denied: AuthAccessWriteScope },
      ),

      Commands.grant(target, [AuthAccessReadScope, AuthAccessWriteScope]),
      Commands.peerLink(
        target,
        { action: "link", input: linkInput },
        { expectLinks: [PEER_SUMMARY] },
      ),

      Commands.grant(target, [AuthAccessReadScope]),
      Commands.peerLink(
        target,
        { action: "unlink", environmentId: PEER_SUMMARY.environmentId },
        { denied: AuthAccessWriteScope, expectLinks: [PEER_SUMMARY] },
      ),

      Commands.grant(target, [AuthAccessReadScope, AuthAccessWriteScope]),
      Commands.peerLink(
        target,
        { action: "unlink", environmentId: PEER_SUMMARY.environmentId },
        { expectLinks: [] },
      ),
    );
  });

  it.effect(
    "rejects direct requestGuarded and runStreamGuarded calls outside RpcPermissionGuard before socket",
    () => {
      const target = Commands.host("target", { label: "Target Host" });

      return Story.make({ name: "permissions-unguarded-rpc-rejection", hosts: [target] })(
        Commands.connect(target),
        Commands.expectUnguardedRejected(target, "unary", WS_METHODS.scheduledTasksDelete, {
          id: ScheduledTaskId.make("task"),
        }),
        Commands.expectUnguardedRejected(target, "stream", WS_METHODS.gitRunStackedAction, {
          actionId: "test-action",
          cwd: "/repo",
          action: "commit",
        }),
      );
    },
  );

  it.effect(
    "single-flights concurrent EnvironmentSessions.authorize calls and invalidates cache on credential rotation",
    () => {
      const target = Commands.host("target-auth-service", { label: "Auth Service Host" });

      const registration = (
        host: {
          readonly environmentId: EnvironmentId;
          readonly httpBaseUrl: string;
          readonly wsBaseUrl: string;
          readonly descriptor: { readonly label: string };
        },
        token: string,
      ) => {
        const connectionId = `bearer:${host.environmentId}`;
        return new BearerConnectionRegistration({
          target: new BearerConnectionTarget({
            environmentId: host.environmentId,
            label: host.descriptor.label,
            connectionId,
          }),
          profile: new BearerConnectionProfile({
            connectionId,
            environmentId: host.environmentId,
            label: host.descriptor.label,
            httpBaseUrl: host.httpBaseUrl,
            wsBaseUrl: host.wsBaseUrl,
          }),
          credential: new BearerConnectionCredential({ token }),
        });
      };

      return Story.make({
        name: "permissions-sessions-single-flight-and-rotation",
        hosts: [target],
      })(
        Story.do("register platform bearer v1 and wait until connected", (state) =>
          Effect.gen(function* () {
            yield* state.platform.setPlatformRegistrations([
              registration(state.host(target), "token-v1"),
            ]);
            yield* state.awaitState(target.environmentId, (s) => s.phase === "connected");
          }),
        ),
        Story.do(
          "coalesce concurrent authorize requests and invalidate cached grants on token replacement",
          (state) =>
            Effect.gen(function* () {
              const host = state.host(target);
              const sessions = Context.get(
                state.runtimeContext(),
                EnvironmentSessions.EnvironmentSessions,
              );
              const started = yield* Deferred.make<void>();
              const release = yield* Deferred.make<void>();
              let sessionFetches = 0;

              host.setHttpHandler("/api/auth/session", ({ headers }) =>
                Effect.gen(function* () {
                  sessionFetches += 1;
                  const auth = headers.get("authorization");
                  if (sessionFetches === 1) {
                    yield* Deferred.succeed(started, undefined);
                    yield* Deferred.await(release);
                  }
                  const scopes = auth === "Bearer token-v2" ? [AuthOrchestrationOperateScope] : [];
                  return Response.json({
                    authenticated: true,
                    auth: host.serverConfig.auth,
                    sessionMethod: "bearer-access-token",
                    role: "owner",
                    scopes,
                  });
                }),
              );

              // Three concurrent authorize calls must coalesce into one /api/auth/session request.
              const pending = yield* Effect.all(
                [
                  Effect.exit(
                    sessions.authorize(target.environmentId, WS_METHODS.scheduledTasksDelete),
                  ),
                  Effect.exit(
                    sessions.authorize(target.environmentId, WS_METHODS.scheduledTasksDelete),
                  ),
                  Effect.exit(
                    sessions.authorize(target.environmentId, WS_METHODS.scheduledTasksDelete),
                  ),
                ],
                { concurrency: "unbounded" },
              ).pipe(Effect.forkChild);
              yield* Deferred.await(started);
              yield* Deferred.succeed(release, undefined);
              const results = yield* Fiber.join(pending);
              expect(results.every(Exit.isFailure)).toBe(true);
              expect(sessionFetches).toBe(1);

              // Replacing the bearer credential on the same connected session must bust the 30s cache.
              const sessionBefore = Option.flatten(
                yield* sessions
                  .transportSession(target.environmentId)
                  .pipe(Stream.filter(Option.isSome), Stream.runHead),
              );
              yield* state.platform.setPlatformRegistrations([registration(host, "token-v2")]);
              yield* sessions.preparedConnection(target.environmentId).pipe(
                Stream.filter((prepared) =>
                  Option.exists(
                    prepared,
                    (conn) =>
                      conn.httpAuthorization?._tag === "Bearer" &&
                      conn.httpAuthorization.token === "token-v2",
                  ),
                ),
                Stream.runHead,
              );
              yield* sessions.authorize(target.environmentId, WS_METHODS.scheduledTasksDelete);
              expect(sessionFetches).toBe(2);
              const supervisorSessionAfter = yield* state
                .registry()
                .run(
                  target.environmentId,
                  EnvironmentSupervisor.EnvironmentSupervisor.pipe(
                    Effect.flatMap((supervisor) => SubscriptionRef.get(supervisor.session)),
                  ),
                );
              const sessionAfter = Option.flatten(
                yield* sessions
                  .transportSession(target.environmentId)
                  .pipe(Stream.filter(Option.isSome), Stream.runHead),
              );
              const generationAfter = yield* Stream.runHead(
                sessions.sessionGeneration(target.environmentId),
              );
              expect(Option.getOrNull(supervisorSessionAfter)).toBe(
                Option.getOrNull(sessionBefore),
              );
              expect(Option.getOrNull(sessionAfter)).toBe(Option.getOrNull(sessionBefore));
              expect(Option.getOrNull(generationAfter)).toBe(1);
            }),
        ),
      );
    },
  );
});
