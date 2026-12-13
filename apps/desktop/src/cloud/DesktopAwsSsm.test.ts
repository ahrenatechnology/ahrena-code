import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import { assert, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, type DesktopSsmState } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Net from "@t3tools/shared/Net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopAwsSsm from "./DesktopAwsSsm.ts";

const context = { profileName: "atlas", accountId: "111111111111", region: "us-east-1" };
const node = { id: "i-0123456789abcdef0", status: "Online", platform: "Linux" };
function fixture(
  options: {
    account?: string;
    platform?: "darwin" | "win32";
    pages?: boolean;
    enabled?: boolean;
    descriptorId?: string;
    blocked?: boolean;
  } = {},
) {
  let enabled = options.enabled ?? true;
  const calls: string[][] = [];
  const closed = Deferred.makeUnsafe<void>();
  const started = Deferred.makeUnsafe<void>();
  const dropped = Deferred.makeUnsafe<void>();
  let httpCalls = 0;
  const layer = DesktopAwsSsm.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, options.platform ?? "darwin"),
        Layer.mock(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.sync(() =>
            Option.some({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: enabled }),
          ),
        }),
        Layer.mock(DesktopShellEnvironment.DesktopShellEnvironment, {
          awaitDiscovery: Effect.succeed(true),
        }),
        Layer.mock(Net.NetService, { reserveLoopbackPort: () => Effect.succeed(41773) }),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              httpCalls++;
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  environmentId: options.descriptorId ?? "fixture-env",
                  label: "Atlas",
                  platform: { os: "linux", arch: "x64" },
                  serverVersion: "1.0.0",
                  capabilities: { repositoryIdentity: true },
                }),
              );
            }),
          ),
        ),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              const args = (command as unknown as { args: readonly string[] }).args;
              calls.push([...args]);
              const tunnel = args.includes("start-session");
              if (tunnel) {
                yield* Deferred.succeed(started, undefined);
                yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined));
              }
              const output =
                args[0] === "sts"
                  ? JSON.stringify(options.account ?? context.accountId)
                  : tunnel
                    ? "Port 41773 opened for sessionId synthetic-session\n"
                    : JSON.stringify({
                        nodes: [node],
                        nextToken:
                          options.pages && !args.includes("--starting-token")
                            ? "synthetic-page-2"
                            : null,
                      });
              const exitCode = tunnel
                ? Deferred.await(dropped).pipe(Effect.as(ChildProcessSpawner.ExitCode(1)))
                : Effect.succeed(ChildProcessSpawner.ExitCode(0));
              return ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                stdout:
                  options.blocked && tunnel
                    ? Stream.never
                    : Stream.make(new TextEncoder().encode(output)),
                stderr: Stream.empty,
                all: Stream.empty,
                exitCode,
                exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
                isRunning: Effect.succeed(true),
                kill: () => Effect.void,
                stdin: Sink.drain,
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
                unref: Effect.succeed(Effect.void),
              });
            }),
          ),
        ),
      ),
    ),
  );
  return {
    layer,
    calls,
    closed,
    started,
    dropped,
    httpCalls: () => httpCalls,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
  };
}
const waitFor = (predicate: (state: DesktopSsmState) => boolean) =>
  Effect.gen(function* () {
    const service = yield* DesktopAwsSsm.DesktopAwsSsm;
    const done = yield* Deferred.make<DesktopSsmState>();
    yield* service.subscribe((state) =>
      predicate(state) ? Deferred.succeed(done, state).pipe(Effect.asVoid) : Effect.void,
    );
    const current = yield* service.getState;
    return predicate(current) ? current : yield* Deferred.await(done);
  });
const discovered = waitFor((state) => state.phase === "available" || state.phase === "failed");
const connect = { action: "connect", context, instanceId: node.id, remotePort: 3773 } as const;

it.effect("does not run at startup or when disabled", () => {
  const f = fixture({ enabled: false });
  return Effect.gen(function* () {
    const s = yield* DesktopAwsSsm.DesktopAwsSsm;
    yield* s.getState;
    yield* s.control({ action: "discover", context });
    assert.lengthOf(f.calls, 0);
  }).pipe(Effect.provide(f.layer));
});
it.effect("verifies the account before bounded paginated read-only discovery", () => {
  const f = fixture({ pages: true });
  return Effect.gen(function* () {
    const s = yield* DesktopAwsSsm.DesktopAwsSsm;
    yield* s.control({ action: "discover", context });
    const state = yield* discovered;
    assert.equal(state.phase, "available");
    assert.equal(f.calls[0]?.[0], "sts");
    assert.equal(f.calls.length, 3);
    assert.include(f.calls[2]!, "synthetic-page-2");
    assert.isFalse(f.calls.some((args) => args.includes("start-session")));
  }).pipe(Effect.provide(f.layer));
});
it.effect("refuses an unexpected account before discovery or tunnel creation", () => {
  const f = fixture({ account: "222222222222" });
  return Effect.gen(function* () {
    const s = yield* DesktopAwsSsm.DesktopAwsSsm;
    yield* s.control({ action: "discover", context });
    assert.equal((yield* discovered).problem, "identity-mismatch");
    assert.lengthOf(f.calls, 1);
  }).pipe(Effect.provide(f.layer));
});
it.effect("owns a tunnel until disconnect and discovers Code before offering pairing", () => {
  const f = fixture();
  return Effect.gen(function* () {
    const s = yield* DesktopAwsSsm.DesktopAwsSsm;
    yield* s.control({ action: "discover", context });
    yield* discovered;
    yield* s.control(connect);
    const state = yield* waitFor((value) => value.phase === "ready");
    assert.equal(state.tunnel?.environmentId, "fixture-env");
    assert.equal(state.tunnel?.httpBaseUrl, "http://127.0.0.1:41773");
    assert.equal((yield* s.control({ action: "discover", context })).problem, "busy");
    yield* s.control({ action: "disconnect" });
    yield* Deferred.await(f.closed);
    assert.equal((yield* discovered).problem, "stopped");
    assert.isFalse(
      f.calls.some((args) => args.includes("send-command") || args.includes("logout")),
    );
  }).pipe(Effect.provide(f.layer));
});
it.effect.each([false, true])(
  "cancels a pending tunnel before HTTP probing (Labs off: %s)",
  (disable) => {
    const f = fixture({ blocked: true });
    return Effect.gen(function* () {
      const s = yield* DesktopAwsSsm.DesktopAwsSsm;
      yield* s.control({ action: "discover", context });
      yield* discovered;
      yield* s.control(connect);
      yield* Deferred.await(f.started);
      if (disable) {
        f.setEnabled(false);
        yield* s.configure;
      } else yield* s.control({ action: "disconnect" });
      yield* Deferred.await(f.closed);
      yield* discovered;
      assert.equal(f.httpCalls(), 0);
    }).pipe(Effect.provide(f.layer));
  },
);
it.effect("refuses a different environment and clears a dropped tunnel", () => {
  const f = fixture();
  return Effect.gen(function* () {
    const s = yield* DesktopAwsSsm.DesktopAwsSsm;
    yield* s.control({ action: "discover", context });
    yield* discovered;
    yield* s.control({ ...connect, expectedEnvironmentId: EnvironmentId.make("other-env") });
    assert.equal(
      (yield* waitFor((value) => value.phase === "failed")).problem,
      "identity-mismatch",
    );
    yield* s.control(connect);
    yield* waitFor((value) => value.phase === "ready");
    yield* Deferred.succeed(f.dropped, undefined);
    assert.isNull((yield* waitFor((value) => value.phase === "failed")).tunnel);
  }).pipe(Effect.provide(f.layer));
});

it.effect("does not start unmanaged process trees on Windows", () => {
  const f = fixture({ platform: "win32" });
  return Effect.gen(function* () {
    const s = yield* DesktopAwsSsm.DesktopAwsSsm;
    assert.equal((yield* s.control({ action: "discover", context })).problem, "unsupported");
    assert.lengthOf(f.calls, 0);
  }).pipe(Effect.provide(f.layer));
});

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "stops the owned native CLI and plugin process tree without leaving its loopback listener",
  () =>
    Effect.gen(function* () {
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const nativeNet = yield* Net.NetService;
      const fixturePath = NodeURL.fileURLToPath(
        new URL("../../../../scripts/fixtures/cloud-ssm/worker.cjs", import.meta.url),
      );
      const layer = DesktopAwsSsm.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, HostProcess.Platform.defaultValue()),
            Layer.mock(DesktopClientSettings.DesktopClientSettings, {
              get: Effect.succeedSome({
                ...DEFAULT_CLIENT_SETTINGS,
                cloudConnectionsEnabled: true,
              }),
            }),
            Layer.mock(DesktopShellEnvironment.DesktopShellEnvironment, {
              awaitDiscovery: Effect.succeed(true),
            }),
            Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) => {
                const standard = command as ChildProcess.StandardCommand;
                return realSpawner.spawn(
                  ChildProcess.make(
                    process.execPath,
                    [fixturePath, ...standard.args],
                    standard.options,
                  ),
                );
              }),
            ),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* DesktopAwsSsm.DesktopAwsSsm;
        yield* service.control({ action: "discover", context });
        yield* discovered;
        yield* service.control(connect);
        const ready = yield* waitFor(
          (value) => value.phase === "ready" || value.phase === "failed",
        );
        assert.equal(ready.phase, "ready");
        const port = Number(new URL(ready.tunnel!.httpBaseUrl).port);
        assert.isTrue(yield* nativeNet.hasListenerOnHost(port, "127.0.0.1"));
        yield* service.control({ action: "disconnect" });
        yield* discovered;
        assert.isFalse(yield* nativeNet.hasListenerOnHost(port, "127.0.0.1"));
      }).pipe(Effect.provide(layer));
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerUndici, Net.layer)),
      Effect.scoped,
    ),
);
