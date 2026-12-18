import * as Deferred from "effect/Deferred";
import { DEFAULT_CLIENT_SETTINGS, type DesktopAwsState } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopAwsCloud from "./DesktopAwsCloud.ts";

function setup(
  options: { enabled?: boolean; blockedLogin?: boolean; sso?: boolean; account?: string } = {},
) {
  let enabled = options.enabled ?? true;
  let names = "atlas\norbit\n--bad\n";
  const loginStarted = Deferred.makeUnsafe<void>();
  const loginClosed = Deferred.makeUnsafe<void>();
  const commands: readonly string[][] = [];
  const recorded = commands as string[][];
  const layer = DesktopAwsCloud.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "darwin"),
        Layer.mock(DesktopShellEnvironment.DesktopShellEnvironment, {
          awaitDiscovery: Effect.succeed(true),
        }),
        Layer.mock(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.sync(() =>
            Option.some({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: enabled }),
          ),
        }),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              const args = command._tag === "StandardCommand" ? command.args.map(String) : [];
              recorded.push([...args]);
              const login = args[0] === "sso";
              if (login) {
                yield* Deferred.succeed(loginStarted, undefined);
                yield* Effect.addFinalizer(() => Deferred.succeed(loginClosed, undefined));
              }
              const config = args[0] === "configure" && args[1] === "get";
              const stdout =
                args[0] === "--version"
                  ? "aws-cli/2.43.0"
                  : args[1] === "list-profiles"
                    ? names
                    : config
                      ? options.sso === false
                        ? ""
                        : "fixture-session"
                      : args[0] === "sts"
                        ? JSON.stringify(options.account ?? "111111111111")
                        : "sensitive login output";
              const code = config && options.sso === false ? 1 : 0;
              const exitCode =
                login && options.blockedLogin
                  ? Effect.never
                  : Effect.succeed(ChildProcessSpawner.ExitCode(code));
              return ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                stdout: Stream.make(new TextEncoder().encode(stdout)),
                stderr: Stream.make(new TextEncoder().encode("sensitive stderr")),
                all: Stream.empty,
                exitCode,
                exitStatus: Effect.map(exitCode, (value) => ({ _tag: "Exited", code: value })),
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
    commands,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    removeProfile: () => {
      names = "orbit";
    },
    loginStarted,
    loginClosed,
  };
}
const settle = Effect.gen(function* () {
  const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
  const completed = yield* Deferred.make<DesktopAwsState>();
  yield* cloud.subscribe((state) =>
    state.activeProfile ? Effect.void : Deferred.succeed(completed, state).pipe(Effect.asVoid),
  );
  const current = yield* cloud.getState;
  return current.activeProfile ? yield* Deferred.await(completed) : current;
});

it.effect("does not invoke AWS at startup or when Labs is disabled", () => {
  const fixture = setup({ enabled: false });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    assert.equal((yield* cloud.getState).status, "disabled");
    yield* cloud.refresh;
    yield* cloud.control({ profileName: "atlas", action: "sign-in" });
    assert.lengthOf(fixture.commands, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect(
  "lists local profiles without authenticating and signs in only on explicit request",
  () => {
    const fixture = setup();
    return Effect.gen(function* () {
      const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
      yield* cloud.getState;
      assert.lengthOf(fixture.commands, 0);
      const discovered = yield* cloud.refresh;
      assert.deepEqual(
        discovered.profiles.map((profile) => profile.name),
        ["atlas", "orbit"],
      );
      assert.isFalse(fixture.commands.some((args) => args[0] === "sso" || args[0] === "sts"));
      yield* cloud.control({ profileName: "atlas", action: "sign-in" });
      const completed = yield* settle;
      assert.equal(completed?.profiles[0]?.state, "ready");
      assert.equal(completed?.profiles[0]?.accountId, "111111111111");
      assert.deepEqual(
        fixture.commands.find((args) => args[0] === "sso"),
        ["sso", "login", "--profile", "atlas"],
      );
      assert.notInclude(JSON.stringify(completed), "sensitive");
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("checks an existing session without launching login", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    yield* cloud.refresh;
    yield* cloud.control({ profileName: "atlas", action: "verify" });
    assert.equal((yield* settle)?.profiles[0]?.state, "ready");
    assert.isFalse(fixture.commands.some((args) => args[0] === "sso"));
  }).pipe(Effect.provide(fixture.layer));
});

it.effect.each([false, true])(
  "cancels the owned pending login without logout (Labs off: %s)",
  (disable) => {
    const fixture = setup({ blockedLogin: true });
    return Effect.gen(function* () {
      const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
      yield* cloud.refresh;
      yield* cloud.control({ profileName: "atlas", action: "sign-in" });
      yield* Deferred.await(fixture.loginStarted);
      assert.equal(
        (yield* cloud.control({ profileName: "orbit", action: "sign-in" })).problem,
        "busy",
      );
      if (disable) {
        fixture.setEnabled(false);
        yield* cloud.configure;
      } else yield* cloud.control({ profileName: "atlas", action: "cancel" });
      yield* Deferred.await(fixture.loginClosed);
      fixture.setEnabled(true);
      const result = yield* settle;
      assert.equal(result?.profiles[0]?.state, "cancelled");
      assert.isFalse(fixture.commands.some((args) => args.includes("logout") || args[0] === "sts"));
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("refuses removed and non-SSO profiles before login", () => {
  const fixture = setup({ sso: false });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    yield* cloud.refresh;
    yield* cloud.control({ profileName: "atlas", action: "sign-in" });
    assert.equal((yield* settle)?.problem, "not-sso");
    fixture.removeProfile();
    yield* cloud.control({ profileName: "atlas", action: "sign-in" });
    assert.equal((yield* settle)?.problem, "unknown-profile");
    assert.isFalse(fixture.commands.some((args) => args[0] === "sso"));
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("does not publish unrecognized identity output", () => {
  const fixture = setup({ account: "sensitive-not-an-account" });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    yield* cloud.refresh;
    yield* cloud.control({ profileName: "atlas", action: "verify" });
    const result = yield* settle;
    assert.equal(result?.profiles[0]?.state, "failed");
    assert.notInclude(JSON.stringify(result), "sensitive");
  }).pipe(Effect.provide(fixture.layer));
});
