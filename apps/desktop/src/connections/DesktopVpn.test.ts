import * as Fiber from "effect/Fiber";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as ChildProcess from "effect/process/ChildProcess";
import * as TestClock from "effect/testing/TestClock";
import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopVpn from "./DesktopVpn.ts";

function setup(
  input: {
    enabled?: boolean;
    platform?: NodeJS.Platform;
    installed?: boolean;
    output?: string;
    exitCode?: number;
    outputForCommand?: (command: { command: string; args: readonly string[] }) => string;
    removed?: boolean;
    bindings?: boolean;
    spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
  } = {},
) {
  const commands: { command: string; args: readonly string[] }[] = [];
  let enabled = input.enabled ?? true;
  const exitCode = Effect.succeed(ChildProcessSpawner.ExitCode(input.exitCode ?? 0));
  const layer = DesktopVpn.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, {
          get: Effect.succeedSome(
            JSON.stringify({
              targets: [{ environmentId: "vpn-test", label: "Test environment" }],
              removedEnvironmentIds: input.removed ? ["vpn-test"] : [],
            }),
          ),
        }),
        Layer.succeed(HostProcess.Platform, input.platform ?? "darwin"),
        FileSystem.layerNoop({ exists: () => Effect.succeed(input.installed ?? true) }),
        Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.sync(() =>
            Option.some({
              ...DEFAULT_CLIENT_SETTINGS,
              localVpnIntegrationEnabled: enabled,
              localVpnEnvironmentBindings:
                input.bindings === false
                  ? []
                  : [{ environmentId: EnvironmentId.make("vpn-test"), profileName: "Atlas" }],
            }),
          ),
          set: (value) =>
            Effect.sync(() => {
              enabled = value.localVpnIntegrationEnabled;
            }),
        }),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          input.spawner ??
            ChildProcessSpawner.make((command) => {
              const standard = command as ChildProcess.StandardCommand;
              const recorded = { command: standard.command, args: standard.args.map(String) };
              commands.push(recorded);
              return Effect.succeed(
                ChildProcessSpawner.makeHandle({
                  pid: ChildProcessSpawner.ProcessId(1),
                  stdout: Stream.make(
                    new TextEncoder().encode(
                      input.outputForCommand?.(recorded) ??
                        input.output ??
                        '{"running":false,"profiles":[]}',
                    ),
                  ),
                  stderr: Stream.make(new TextEncoder().encode("sensitive stderr must not escape")),
                  all: Stream.empty,
                  exitCode,
                  exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
                  isRunning: Effect.succeed(false),
                  kill: () => Effect.void,
                  stdin: Sink.drain,
                  getInputFd: () => Sink.drain,
                  getOutputFd: () => Stream.empty,
                  unref: Effect.succeed(Effect.void),
                }),
              );
            }),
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
  };
}

describe("local VPN integration", () => {
  it.live("releases a stuck native command when its caller is interrupted", () =>
    Effect.gen(function* () {
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const ready = yield* Deferred.make<void>();
      const spawned = yield* Deferred.make<ChildProcessSpawner.ChildProcessHandle>();
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          const standard = command as ChildProcess.StandardCommand;
          const handle = yield* realSpawner.spawn(
            ChildProcess.make(
              process.execPath,
              [
                "-e",
                `
              process.on('SIGTERM', () => {});
              setInterval(() => {}, 1000);
              process.stdout.write('ready');
            `,
              ],
              standard.options,
            ),
          );
          yield* Deferred.succeed(spawned, handle);
          return ChildProcessSpawner.makeHandle({
            ...handle,
            stdout: handle.stdout.pipe(Stream.tap(() => Deferred.succeed(ready, undefined))),
          });
        }),
      );
      yield* Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const request = yield* vpn.refresh.pipe(Effect.forkScoped);
        yield* Deferred.await(ready);
        yield* Fiber.interrupt(request);
        assert.isFalse(yield* (yield* Deferred.await(spawned)).isRunning);
      }).pipe(Effect.provide(setup({ spawner }).layer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect.each([
    [{ enabled: DEFAULT_CLIENT_SETTINGS.localVpnIntegrationEnabled }, "disabled"],
    [{ platform: "win32" }, "unsupported"],
    [{ installed: false }, "not-installed"],
  ] as const)("refuses unavailable capability %j", ([input, expected]) => {
    const { layer, commands } = setup(input);
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      assert.equal((yield* vpn.refresh).status, expected);
      assert.equal(
        (yield* vpn.control({ profileName: "Atlas", action: "connect" })).status,
        expected,
      );
      assert.equal((yield* Effect.flip(vpn.openClient)).reason, expected);
      assert.lengthOf(commands, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "does no discovery until requested, reports multiple profiles, and gates after disabling",
    () => {
      const { layer, commands, setEnabled } = setup({
        output: JSON.stringify({
          running: true,
          profiles: [
            { name: 'Atlas " quoted', state: "CONNECTED" },
            { name: "Orbit", state: "CONNECTED" },
            { name: "Unknown", state: "NEW_STATE" },
          ],
        }),
      });
      return Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        assert.equal((yield* vpn.getState).status, "unchecked");
        assert.lengthOf(commands, 0);
        const state = yield* vpn.refresh;
        assert.deepEqual(
          state.profiles.map((profile) => profile.state),
          ["connected", "connected", "unknown"],
        );
        assert.equal((yield* vpn.getState).checkedAt, state.checkedAt);
        assert.equal(commands[0]?.command, "/usr/bin/osascript");
        assert.notInclude(commands[0]?.args.join(" ") ?? "", 'Atlas " quoted');
        setEnabled(false);
        assert.equal((yield* vpn.getState).status, "disabled");
        assert.equal((yield* vpn.refresh).status, "disabled");
        assert.lengthOf(commands, 1);
        setEnabled(true);
        assert.deepEqual((yield* vpn.getState).profiles, state.profiles);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect.each([
    { output: "secret malformed output", logged: { reason: "decode-failed", exitCode: 0 } },
    {
      output: JSON.stringify({ running: true, profiles: [{ name: "", state: "CONNECTED" }] }),
      logged: { reason: "state-decode-failed", exitCode: 0 },
    },
    {
      output: JSON.stringify({
        running: true,
        profiles: [{ name: "secret".repeat(60), state: "CONNECTED" }],
      }),
      logged: { reason: "state-decode-failed", exitCode: 0 },
    },
    { output: "secret output", exitCode: 1, logged: { reason: "failed", exitCode: 1 } },
    { output: "x".repeat(65_537), logged: { reason: "output-limit", exitCode: null } },
  ])("redacts failed reads %j", (input) => {
    const { layer } = setup(input);
    const logged: string[] = [];
    const logger = Logger.make(({ message }) => {
      logged.push(JSON.stringify(message));
    });
    return Effect.gen(function* () {
      const state = yield* (yield* DesktopVpn.DesktopVpn).refresh;
      assert.deepEqual(
        { status: state.status, profiles: state.profiles, checkedAt: state.checkedAt },
        {
          status: "unavailable",
          profiles: [],
          checkedAt: null,
        },
      );
      assert.lengthOf(logged, 1);
      assert.deepEqual(JSON.parse(logged[0] ?? "[]"), [
        "Could not run the VPN client command.",
        { operation: "read", ...input.logged },
      ]);
      assert.notMatch(logged[0] ?? "", /secret|xxxx|sensitive/);
    }).pipe(
      Effect.provide(Layer.mergeAll(layer, Logger.layer([logger], { mergeWithExisting: false }))),
    );
  });

  it.effect(
    "opens only the installed client, without commands to connect or import profiles",
    () => {
      const { layer, commands } = setup();
      return Effect.gen(function* () {
        yield* (yield* DesktopVpn.DesktopVpn).openClient;
        assert.equal(commands[0]?.command, "/usr/bin/open");
        assert.deepEqual(commands[0]?.args, ["-a", "/Applications/Tunnelblick.app"]);
      }).pipe(Effect.provide(layer));
    },
  );
});

function simulatedClient(
  input: {
    other?: string;
    commandProblem?: string;
    remainConnecting?: boolean;
    name?: string;
  } = {},
) {
  const name = input.name ?? "Atlas";
  let state = "EXITING";
  const outputForCommand = (command: { command: string; args: readonly string[] }) => {
    const action = command.args.at(-2);
    if (action === "connect" || action === "disconnect") {
      state =
        action === "disconnect" ? "EXITING" : input.remainConnecting ? "CONNECTING" : "CONNECTED";
      return JSON.stringify({ problem: input.commandProblem ?? null });
    }
    return JSON.stringify({
      running: true,
      profiles: [{ name, state }, ...(input.other ? [{ name: "Orbit", state: input.other }] : [])],
    });
  };
  return {
    outputForCommand,
    setState: (value: string) => {
      state = value;
    },
  };
}
const dispatchedCommands = (commands: readonly { args: readonly string[] }[]) =>
  commands.filter((command) => ["connect", "disconnect"].includes(command.args.at(-2) ?? ""));

describe("VPN controls", () => {
  it.effect(
    "connects and disconnects the linked environment only after observing the requested state",
    () => {
      const { layer, commands } = setup(simulatedClient());
      return Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const connected = yield* vpn.control({ profileName: "Atlas", action: "connect" });
        assert.equal(connected.profiles[0]?.state, "connected");
        assert.isNull(connected.operation);
        assert.isNull(connected.problem);
        assert.equal(connected.environments?.[0]?.label, "Test environment");
        const disconnected = yield* vpn.control({ profileName: "Atlas", action: "disconnect" });
        assert.equal(disconnected.profiles[0]?.state, "disconnected");
        assert.isNull(disconnected.operation);
        assert.lengthOf(dispatchedCommands(commands), 2);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect.each(["CONNECTED", "CONNECTING", "FUTURE_STATE"])(
    "blocks a second VPN when another profile is %s",
    (other) => {
      const { layer, commands } = setup(simulatedClient({ other }));
      return Effect.gen(function* () {
        const result = yield* (yield* DesktopVpn.DesktopVpn).control({
          profileName: "Atlas",
          action: "connect",
        });
        assert.equal(result.problem, "other-vpn-active");
        assert.lengthOf(dispatchedCommands(commands), 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect.each([{ bindings: false }, { removed: true }])(
    "refuses connecting an unlinked or removed environment %j",
    (input) => {
      const { layer, commands } = setup({ ...simulatedClient(), ...input });
      return Effect.gen(function* () {
        assert.equal(
          (yield* (yield* DesktopVpn.DesktopVpn).control({
            profileName: "Atlas",
            action: "connect",
          })).problem,
          "missing-environment",
        );
        assert.lengthOf(dispatchedCommands(commands), 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "passes a profile name as one argument and disconnects even after its environment is removed",
    () => {
      const name = 'Work "; do shell script "injected';
      const client = simulatedClient({ name });
      client.setState("CONNECTED");
      const { layer, commands } = setup({ ...client, removed: true });
      return Effect.gen(function* () {
        const result = yield* (yield* DesktopVpn.DesktopVpn).control({
          profileName: name,
          action: "disconnect",
        });
        assert.equal(result.profiles[0]?.state, "disconnected");
        const command = dispatchedCommands(commands)[0];
        assert.equal(command?.args.at(-1), name);
        assert.notInclude(command?.args[3] ?? "", name);
        assert.lengthOf(dispatchedCommands(commands), 1);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("does not replay an uncertain dispatch and still permits a targeted disconnect", () => {
    const client = simulatedClient({ commandProblem: "command-failed" });
    const { layer, commands } = setup(client);
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      const failed = yield* vpn.control({ profileName: "Atlas", action: "connect" });
      assert.equal(failed.operation?.phase, "unconfirmed");
      assert.equal(failed.problem, "command-failed");
      assert.lengthOf(dispatchedCommands(commands), 1);
      // The next fresh read observes completion; a second connect is a no-op.
      yield* vpn.control({ profileName: "Atlas", action: "connect" });
      assert.lengthOf(dispatchedCommands(commands), 1);
      yield* vpn.control({ profileName: "Atlas", action: "disconnect" });
      assert.lengthOf(dispatchedCommands(commands), 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("retains an uncertain connection when another profile is disconnected", () => {
    let orbitActive = false;
    let rejectCancellation = false;
    const { layer, commands } = setup({
      outputForCommand: ({ args }) => {
        if (args.at(-2) === "connect") {
          orbitActive = true;
          return '{"problem":"command-failed"}';
        }
        if (args.at(-2) === "disconnect") {
          if (rejectCancellation) return '{"problem":"missing-profile"}';
          orbitActive = false;
          return '{"problem":null}';
        }
        return JSON.stringify({
          running: true,
          profiles: [
            { name: "Atlas", state: "EXITING" },
            { name: "Orbit", state: orbitActive ? "CONNECTED" : "EXITING" },
          ],
        });
      },
    });
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      yield* vpn.control({ profileName: "Atlas", action: "connect" });
      const after = yield* vpn.control({ profileName: "Orbit", action: "disconnect" });
      assert.equal(after.operation?.profileName, "Atlas");
      assert.equal(after.operation?.phase, "unconfirmed");
      assert.equal(
        (yield* vpn.control({ profileName: "Atlas", action: "connect" })).problem,
        "busy",
      );
      assert.lengthOf(dispatchedCommands(commands), 2);
      rejectCancellation = true;
      const rejected = yield* vpn.control({ profileName: "Atlas", action: "disconnect" });
      assert.equal(rejected.operation?.action, "connect");
      rejectCancellation = false;
      assert.isNull((yield* vpn.control({ profileName: "Atlas", action: "disconnect" })).operation);
    }).pipe(Effect.provide(layer));
  });

  it.effect("queues cancellation while connecting without overlapping native commands", () => {
    const { layer, commands } = setup(simulatedClient({ remainConnecting: true }));
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      const connecting = yield* vpn
        .control({ profileName: "Atlas", action: "connect" })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      const queued = yield* vpn.control({ profileName: "Atlas", action: "disconnect" });
      assert.equal(queued.operation?.action, "disconnect");
      assert.equal(queued.operation?.phase, "running");
      assert.lengthOf(dispatchedCommands(commands), 1);
      assert.equal(
        (yield* vpn.control({ profileName: "Orbit", action: "disconnect" })).problem,
        "busy",
      );
      yield* TestClock.adjust("1 second");
      const stopped = yield* Fiber.join(connecting);
      assert.isNull(stopped.operation);
      assert.equal(stopped.profiles[0]?.state, "disconnected");
      assert.deepEqual(
        dispatchedCommands(commands).map((command) => command.args.at(-2)),
        ["connect", "disconnect"],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "reports unconfirmed connection after bounded polling, rejects duplicates, and permits cancellation",
    () => {
      const { layer, commands } = setup(simulatedClient({ remainConnecting: true }));
      return Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const pending = yield* vpn
          .control({ profileName: "Atlas", action: "connect" })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        assert.equal(
          (yield* vpn.control({ profileName: "Atlas", action: "connect" })).problem,
          "busy",
        );
        yield* TestClock.adjust("20 seconds");
        const result = yield* Fiber.join(pending);
        assert.equal(result.operation?.phase, "unconfirmed");
        assert.equal(result.problem, "not-confirmed");
        assert.lengthOf(dispatchedCommands(commands), 1);
        const cancelled = yield* vpn.control({ profileName: "Atlas", action: "disconnect" });
        assert.equal(cancelled.profiles[0]?.state, "disconnected");
        assert.isNull(cancelled.operation);
      }).pipe(Effect.provide(layer));
    },
  );
  it.effect(
    "disabling Labs during a connection stops observation without sending a disconnect",
    () => {
      const { layer, commands, setEnabled } = setup(simulatedClient({ remainConnecting: true }));
      return Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const pending = yield* vpn
          .control({ profileName: "Atlas", action: "connect" })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        setEnabled(false);
        yield* TestClock.adjust("2 seconds");
        assert.equal((yield* Fiber.join(pending)).status, "disabled");
        assert.lengthOf(dispatchedCommands(commands), 1);
        setEnabled(true);
        assert.equal((yield* vpn.getState).operation?.phase, "unconfirmed");
        assert.equal((yield* vpn.getState).bindings?.[0]?.profileName, "Atlas");
      }).pipe(Effect.provide(layer));
    },
  );
});
