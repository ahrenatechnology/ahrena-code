import * as NodeOS from "node:os"; // @effect-diagnostics nodeBuiltinImport:off - the temporary root of the socket directory
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Random from "effect/Random";

import type * as DesktopEnvironment from "../../../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../../../app/DesktopObservability.ts";
import { ssmPluginPath } from "../SsmPluginPath.ts";
import { socketLocation, type SocketLocation } from "./SsmProxySocket.ts";

type Environment = DesktopEnvironment.DesktopEnvironment["Service"];

const { logInfo, logWarning } = makeComponentLogger("desktop-ssm-proxy-launcher");

export const MARKER = "Written by Ahrena Code: runs the desktop app's ssm-proxy command.";
const MOVED = "Ahrena Code has moved or been removed. Open the app once to update this command.";
const LAUNCHER_NAME = "ahrena-ssm-proxy";
const ENTRY_NAME = "SsmProxyMain.cjs";

const shellWord = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/** What an ssh config's `ProxyCommand` holds: ssh fills in `%h` and `%p`. */
export const proxyCommandOf = (launcher: string, sessionId: string, region: string): string =>
  `${shellWord(launcher)} '%h' '%p' ${sessionId} ${region}`;

export const proxyLauncherPath = (environment: Environment): string =>
  environment.path.join(environment.baseDir, "bin", LAUNCHER_NAME);

/** The login's user id, which names the socket directory. Windows has none, so no socket there. */
const currentUid = (): number | undefined => process.getuid?.();

/** The per-user runtime directory a Linux session provides, when it names an absolute path. */
const runtimeDirectory = (): string | undefined => {
  const value = process.env.XDG_RUNTIME_DIR;
  return value !== undefined && value.startsWith("/") ? value : undefined;
};

/** Where the app serves the socket and the launcher connects; none where there is no uid. */
export const proxySocketLocation = (environment: Environment): Option.Option<SocketLocation> => {
  const uid = currentUid();
  return uid === undefined
    ? Option.none()
    : Option.some(
        socketLocation({
          baseDir: environment.baseDir,
          uid,
          tmpRoot: NodeOS.tmpdir(),
          runtimeDir: environment.platform === "linux" ? runtimeDirectory() : undefined,
        }),
      );
};

/** A launcher is installed only for a packaged, non-AppImage build on a system with sockets and uids. */
export const proxyLauncherSupported = (environment: Environment): boolean =>
  environment.isPackaged &&
  environment.platform !== "win32" &&
  Option.isNone(environment.appImagePath) &&
  Option.isSome(proxySocketLocation(environment));

export interface ProxyLauncherInput {
  readonly executable: string;
  readonly entry: string;
  readonly socketPath: string;
  readonly pluginPath: string;
}

/** The script ssh runs. It holds paths only: no credential is ever written here. */
export const renderProxyLauncher = (input: ProxyLauncherInput): string =>
  [
    "#!/bin/sh",
    `# ${MARKER}`,
    `app=${shellWord(input.executable)}`,
    'if [ ! -x "$app" ]; then',
    `  echo "${MOVED}" >&2`,
    "  exit 127",
    "fi",
    "export ELECTRON_RUN_AS_NODE=1",
    `export AHRENA_SSM_SOCKET=${shellWord(input.socketPath)}`,
    `export AHRENA_SSM_PLUGIN=${shellWord(input.pluginPath)}`,
    `exec "$app" ${shellWord(input.entry)} "$@"`,
    "",
  ].join("\n");

/**
 * Writes the launcher at a stable path under the app's `bin/`, so an ssh config can name it and
 * keep working after an update. A file it did not write is left alone. Windows and AppImage runs
 * get none: a Unix socket and a stable executable path are what the launcher needs.
 */
export const installProxyLauncher = Effect.fn("installProxyLauncher")(
  function* (environment: Environment) {
    const socketPath = Option.map(proxySocketLocation(environment), (place) => place.socketPath);
    if (!proxyLauncherSupported(environment) || Option.isNone(socketPath)) {
      return Option.none<string>();
    }
    const fs = yield* FileSystem.FileSystem;
    const target = proxyLauncherPath(environment);
    const content = renderProxyLauncher({
      executable: process.execPath,
      entry: environment.path.join(environment.dirname, ENTRY_NAME),
      socketPath: socketPath.value,
      pluginPath: ssmPluginPath(environment),
    });
    const existing = yield* fs.readFileString(target).pipe(Effect.option);
    if (Option.isSome(existing) && !existing.value.includes(MARKER)) {
      yield* logWarning("leaving an ssm-proxy launcher the app did not write", { target });
      return Option.none<string>();
    }
    if (Option.getOrUndefined(existing) !== content) {
      yield* fs.makeDirectory(environment.path.dirname(target), { recursive: true });
      const staging = `${target}.${yield* Random.nextIntBetween(0, 0xffffff)}.tmp`;
      yield* fs.writeFileString(staging, content, { mode: 0o755 });
      yield* fs.rename(staging, target);
      yield* logInfo("installed ssm-proxy launcher", { target });
    }
    return Option.some(target);
  },
  Effect.catchCause((cause) =>
    logWarning("could not install the ssm-proxy launcher", {
      cause: Cause.pretty(cause),
    }).pipe(Effect.as(Option.none<string>())),
  ),
);
