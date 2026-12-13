import { DesktopVpnState } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";

const CLIENT_PATH = "/Applications/Tunnelblick.app";
// Ask only for names and states. Do not launch the client during discovery or read its files.
const READ_PROFILES = `
const app = Application('net.tunnelblick.tunnelblick');
if (!app.running()) {
  JSON.stringify({ running: false, profiles: [] });
} else {
  JSON.stringify({ running: true, profiles: app.configurations().slice(0, 256).map(c => ({
    name: c.name().slice(0, 256), state: c.state()
  })) });
}`;
const ClientOutput = Schema.Struct({
  running: Schema.Boolean,
  profiles: Schema.Array(Schema.Struct({ name: Schema.String, state: Schema.String })),
});
const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(ClientOutput));

export class VpnClientError extends Schema.TaggedError<VpnClientError>()("VpnClientError", {
  reason: Schema.Literals(["disabled", "unsupported", "not-installed", "failed", "output-limit"]),
}) {
  override get message() {
    return "Could not access the local VPN client.";
  }
}

export class DesktopVpn extends Context.Service<
  DesktopVpn,
  {
    readonly getState: Effect.Effect<DesktopVpnState>;
    readonly refresh: Effect.Effect<DesktopVpnState>;
    readonly openClient: Effect.Effect<void, VpnClientError>;
  }
>()("@t3tools/desktop/connections/DesktopVpn") {}

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let snapshot: DesktopVpnState = { status: "unchecked", profiles: [], checkedAt: null };
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.localVpnIntegrationEnabled),
    Effect.orElseSucceed(() => false),
  );
  const gate = Effect.fn("DesktopVpn.gate")(function* () {
    if (!(yield* enabled)) return "disabled" as const;
    if (platform !== "darwin") return "unsupported" as const;
    if (!(yield* fs.exists(CLIENT_PATH).pipe(Effect.orElseSucceed(() => false))))
      return "not-installed" as const;
    return null;
  });
  const run = Effect.fn("DesktopVpn.run")(function* (command: string, args: readonly string[]) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* spawner.spawn(ChildProcess.make(command, args, { stdin: "ignore" }));
        let bytes = 0;
        const stdout = process.stdout.pipe(
          Stream.mapEffect((chunk) => {
            bytes += chunk.length;
            return bytes > 65_536
              ? Effect.fail(new VpnClientError({ reason: "output-limit" }))
              : Effect.succeed(chunk);
          }),
          Stream.decodeText(),
          Stream.mkString,
        );
        const [output, , exit] = yield* Effect.all(
          [stdout, process.stderr.pipe(Stream.runDrain), process.exitCode],
          { concurrency: "unbounded" },
        );
        if (Number(exit) !== 0) return yield* new VpnClientError({ reason: "failed" });
        return output;
      }),
    ).pipe(
      Effect.timeout("15 seconds"),
      Effect.mapError(() => new VpnClientError({ reason: "failed" })),
    );
  });
  return DesktopVpn.of({
    getState: Effect.gen(function* () {
      if (!(yield* enabled)) return { status: "disabled", profiles: [], checkedAt: null } as const;
      if (platform !== "darwin")
        return { status: "unsupported", profiles: [], checkedAt: null } as const;
      return snapshot;
    }),
    refresh: Effect.gen(function* () {
      const blocked = yield* gate();
      if (blocked) return { status: blocked, profiles: [], checkedAt: null };
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const result = yield* run("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        READ_PROFILES,
      ]).pipe(
        Effect.flatMap(decodeOutput),
        Effect.map((output) => ({
          status: output.running ? ("available" as const) : ("not-running" as const),
          profiles: output.profiles.map((profile) => ({
            name: profile.name,
            state:
              profile.state === "CONNECTED"
                ? ("connected" as const)
                : profile.state === "EXITING"
                  ? ("disconnected" as const)
                  : [
                        "CONNECTING",
                        "RECONNECTING",
                        "WAIT",
                        "AUTH",
                        "GET_CONFIG",
                        "ASSIGN_IP",
                        "ADD_ROUTES",
                      ].includes(profile.state)
                    ? ("connecting" as const)
                    : ("unknown" as const),
          })),
          checkedAt,
        })),
        Effect.flatMap(Schema.decodeUnknownEffect(DesktopVpnState)),
        Effect.orElseSucceed(() => ({
          status: "unavailable" as const,
          profiles: [],
          checkedAt: null,
        })),
      );
      snapshot = result;
      return result;
    }),
    openClient: Effect.gen(function* () {
      const blocked = yield* gate();
      if (blocked) return yield* new VpnClientError({ reason: blocked });
      yield* run("/usr/bin/open", ["-a", CLIENT_PATH]);
    }),
  });
});

export const layer = Layer.effect(DesktopVpn, make);
