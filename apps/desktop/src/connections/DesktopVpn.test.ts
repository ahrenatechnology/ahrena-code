import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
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
  } = {},
) {
  const commands: { command: string; args: readonly string[] }[] = [];
  let enabled = input.enabled ?? true;
  const exitCode = Effect.succeed(ChildProcessSpawner.ExitCode(input.exitCode ?? 0));
  const layer = DesktopVpn.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, input.platform ?? "darwin"),
        FileSystem.layerNoop({ exists: () => Effect.succeed(input.installed ?? true) }),
        Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.sync(() =>
            Option.some({ ...DEFAULT_CLIENT_SETTINGS, localVpnIntegrationEnabled: enabled }),
          ),
          set: (value) =>
            Effect.sync(() => {
              enabled = value.localVpnIntegrationEnabled;
            }),
        }),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            commands.push(command as unknown as { command: string; args: readonly string[] });
            return Effect.succeed(
              ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                stdout: Stream.make(
                  new TextEncoder().encode(input.output ?? '{"running":false,"profiles":[]}'),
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
  it.effect.each([
    [{ enabled: false }, "disabled"],
    [{ platform: "win32" }, "unsupported"],
    [{ platform: "linux" }, "unsupported"],
    [{ installed: false }, "not-installed"],
  ] as const)("refuses unavailable capability %j", ([input, expected]) => {
    const { layer, commands } = setup(input);
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      assert.equal((yield* vpn.refresh).status, expected);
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
    { output: "secret malformed output" },
    { output: "secret output", exitCode: 1 },
    { output: "x".repeat(65_537) },
  ])("redacts failed reads %j", (input) => {
    const { layer } = setup(input);
    return Effect.gen(function* () {
      assert.deepEqual(yield* (yield* DesktopVpn.DesktopVpn).refresh, {
        status: "unavailable",
        profiles: [],
        checkedAt: null,
      });
    }).pipe(Effect.provide(layer));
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
