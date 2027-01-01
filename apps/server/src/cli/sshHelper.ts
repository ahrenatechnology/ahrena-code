// oxlint-disable effecttsgo/node-builtin-import -- port probes are Promise helpers over raw node:net sockets and a node:http request
// oxlint-disable effecttsgo/global-timers -- wait-ready polls in a plain async loop that sleeps between probes
// oxlint-disable effecttsgo/global-date-in-effect -- the wait-ready deadline is tracked inside a plain async loop wrapped in Effect.promise
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command } from "effect/cli";

import packageJson from "../../package.json" with { type: "json" };
import {
  compareExactServiceVersions,
  decodeServiceUnit,
  isExactServiceVersion,
  SERVICE_RESTART_PENDING_FILE,
  SERVICE_STATE_FILE,
  SERVICE_UNIT_ENV,
  serviceStateActiveVersion,
  serviceUnitBaseDirOf,
} from "../cloud/serviceProtocol.ts";
import * as DesktopUpdateMarker from "../desktopUpdate/DesktopUpdateMarker.ts";
import { defaultHomeOf } from "../legacyHome.ts";
import {
  defaultServiceUnits,
  resolveDefaultServiceHome,
  serviceLauncherIsServing,
  stateDirOwned,
} from "../serviceLauncher.ts";

const canBind = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = NodeNet.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close((error) => resolve(!error));
    });
  });

// macOS permits this bind over a wildcard listener, so also check loopback connectivity.
const answersOnLoopback = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = NodeNet.connect({ port, host: "127.0.0.1" });
    socket.setTimeout(1000);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

const pickPort = Command.make("pick-port", {
  portFile: Argument.String("port-file"),
  defaultPort: Argument.Int("default-port"),
  scanWindow: Argument.Int("scan-window"),
}).pipe(
  Command.withHandler(({ portFile, defaultPort, scanWindow }) =>
    Effect.promise(async () => {
      const raw = NodeFS.existsSync(portFile) ? NodeFS.readFileSync(portFile, "utf8").trim() : "";
      const preferred = Number.parseInt(raw, 10);
      const start = Number.isInteger(preferred) ? preferred : defaultPort;
      for (let port = start; port < start + scanWindow; port += 1) {
        if ((await canBind(port)) && !(await answersOnLoopback(port))) {
          process.stdout.write(String(port));
          return;
        }
      }
      process.exitCode = 1;
    }),
  ),
);

export const probe = (port: number, probeTimeoutMs: number, host = "127.0.0.1") =>
  new Promise<"ready" | "refused" | "not-ready">((resolve) => {
    const request = NodeHttp.get(
      { hostname: host, port, path: "/", timeout: probeTimeoutMs },
      (response) => {
        response.resume();
        response.once("end", () => {
          const status = response.statusCode ?? 0;
          resolve(status >= 200 && status < 300 ? "ready" : "not-ready");
        });
        response.once("close", () => resolve("not-ready"));
      },
    );
    request.once("timeout", () => {
      request.destroy();
      resolve("not-ready");
    });
    request.once("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "ECONNREFUSED" ? "refused" : "not-ready"),
    );
  });

const waitReady = Command.make("wait-ready", {
  port: Argument.Int("port"),
  timeoutMs: Argument.Int("timeout-ms"),
  probeTimeoutMs: Argument.Int("probe-timeout-ms"),
  host: Argument.Literals("host", ["127.0.0.1", "::1"]).pipe(Argument.withDefault("127.0.0.1")),
}).pipe(
  Command.withHandler(({ port, timeoutMs, probeTimeoutMs, host }) =>
    Effect.promise(async () => {
      const deadline = Date.now() + timeoutMs;
      let refusedOnly = true;
      while (Date.now() < deadline) {
        const result = await probe(port, probeTimeoutMs, host);
        if (result === "ready") return;
        refusedOnly &&= result === "refused";
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // The launcher reads 2 as "nothing listens on this port".
      process.exitCode = refusedOnly ? 2 : 1;
    }),
  ),
);

/** Prints `<pid> <port> <loopback host>` for a live default-home server, or exits 1. */
const runtimePort = Command.make("runtime-port", {
  runtimeFile: Argument.String("runtime-file"),
}).pipe(
  Command.withHandler(({ runtimeFile }) =>
    Effect.sync(() => {
      try {
        // oxlint-disable-next-line effecttsgo/global-json-in-effect -- mirrors the shell snippet's loose parse.
        const runtime = JSON.parse(NodeFS.readFileSync(runtimeFile, "utf8")) as {
          pid?: unknown;
          port?: unknown;
          origin?: unknown;
        };
        const pid = Number(runtime.pid);
        const port = Number(runtime.port);
        if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port)) {
          process.exitCode = 1;
          return;
        }
        const origin = new URL(String(runtime.origin ?? ""));
        const host =
          origin.hostname === "[::1]"
            ? "::1"
            : ["127.0.0.1", "localhost"].includes(origin.hostname)
              ? "127.0.0.1"
              : "";
        if (origin.protocol !== "http:" || !host) {
          process.exitCode = 1;
          return;
        }
        process.kill(pid, 0);
        process.stdout.write(`${pid} ${port} ${host}`);
      } catch {
        process.exitCode = 1;
      }
    }),
  ),
);

const decodeRunningServer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Number, serverVersion: Schema.String })),
);

/** True when the runtime file names `pid` and a server version at or above `ownVersion`. */
export const keepsRunningServer = (runtimeJson: string, pid: number, ownVersion: string) =>
  Option.match(decodeRunningServer(runtimeJson), {
    onNone: () => false,
    onSome: (runtime) =>
      runtime.pid === pid &&
      isExactServiceVersion(runtime.serverVersion) &&
      compareExactServiceVersions(runtime.serverVersion, ownVersion) >= 0,
  });

/** Exits 0 when the managed server `pid` runs this version or a newer one, else 1. */
const keepServer = Command.make("keep-server", {
  runtimeFile: Argument.String("runtime-file"),
  pid: Argument.Int("pid"),
}).pipe(
  Command.withHandler(({ runtimeFile, pid }) =>
    Effect.sync(() => {
      const runtimeJson = NodeFS.existsSync(runtimeFile)
        ? NodeFS.readFileSync(runtimeFile, "utf8")
        : "";
      if (!keepsRunningServer(runtimeJson, pid, packageJson.version)) process.exitCode = 1;
    }),
  ),
);

const updateRemaining = Command.make("update-remaining", {
  markerFile: Argument.String("marker-file"),
}).pipe(
  Command.withHandler(({ markerFile }) =>
    DesktopUpdateMarker.DesktopUpdateMarker.use((marker) => marker.remainingWait(markerFile)).pipe(
      Effect.flatMap((remaining) =>
        Effect.sync(() => {
          process.stdout.write(Option.match(remaining, { onNone: () => "", onSome: String }));
        }),
      ),
    ),
  ),
  Command.provide(DesktopUpdateMarker.layer),
);

/** Exits 0 while a server holds this home or a boot service is about to start one. */
const homeOwned = Command.make("home-owned", {
  baseDir: Argument.String("base-dir"),
}).pipe(
  Command.withHandler(({ baseDir }) =>
    Effect.promise(async () => {
      if (!((await serviceLauncherIsServing(baseDir)) || (await stateDirOwned(baseDir)))) {
        process.exitCode = 1;
      }
    }),
  ),
);

const realPath = (path: string) => NodeFSP.realpath(path).catch(() => NodePath.resolve(path));

// `service install` marks the restart pending before it writes the unit and clears the mark once
// the service started, so a fresh mark with no unit yet is an install still writing it.
const INSTALL_IN_PROGRESS_MS = 5 * 60 * 1000;

/**
 * Whether a boot service serves `baseDir`, and whether it runs a version older than `version`
 * (`update`) or not (`current`), or is still being installed for it (`installing`). An SSH launch
 * never starts a server beside one.
 */
export async function serviceOwnerOf(input: {
  readonly baseDir: string;
  readonly serviceUnits: ReadonlyArray<{ readonly path: string }>;
  /** Units an older Ahrena installed under T3 Code's names: `service install` moves them. */
  readonly legacyServiceUnits?: ReadonlyArray<{ readonly path: string }>;
  readonly version: string;
  /** Epoch milliseconds, to tell an install in progress from a mark an old one left. */
  readonly now: number;
}): Promise<"update" | "current" | "legacy" | "installing" | undefined> {
  const home = await realPath(input.baseDir);
  const servesHome = async (unit: { readonly path: string }) => {
    const contents = await NodeFSP.readFile(unit.path).then(decodeServiceUnit, () => undefined);
    const unitHome = contents === undefined ? undefined : serviceUnitBaseDirOf(contents);
    return unitHome !== undefined && (await realPath(unitHome)) === home;
  };
  for (const unit of input.serviceUnits) {
    if (!(await servesHome(unit))) continue;
    const activeVersion = await NodeFSP.readFile(
      NodePath.join(input.baseDir, "runtime", SERVICE_STATE_FILE),
      "utf8",
    ).then(serviceStateActiveVersion, () => undefined);
    return activeVersion !== undefined &&
      compareExactServiceVersions(activeVersion, input.version) >= 0
      ? "current"
      : "update";
  }
  for (const unit of input.legacyServiceUnits ?? []) {
    if (await servesHome(unit)) return "legacy";
  }
  const restartPending = await NodeFSP.stat(
    NodePath.join(input.baseDir, "runtime", SERVICE_RESTART_PENDING_FILE),
  ).catch(() => undefined);
  return restartPending !== undefined && input.now - restartPending.mtimeMs < INSTALL_IN_PROGRESS_MS
    ? "installing"
    : undefined;
}

const runtimeReady = async (versionDir: string, version: string) => {
  const [entry, sentinel] = await Promise.all([
    NodeFSP.stat(NodePath.join(versionDir, "t3")).catch(() => undefined),
    NodeFSP.readFile(NodePath.join(versionDir, ".install-complete"), "utf8").catch(() => ""),
  ]);
  return entry?.isFile() === true && sentinel.trim() === version;
};

// VACUUM INTO writes a consistent copy from a read transaction; integrity_check proves it before
// the copy takes its final name. The copy is never removed, so it outlives the home's move.
async function backupLegacyDatabase(dbPath: string, backupDir: string, backupName: string) {
  const { DatabaseSync } = await import("node:sqlite");
  await NodeFSP.mkdir(backupDir, { recursive: true, mode: 0o700 });
  const backupPath = NodePath.join(backupDir, backupName);
  const partialPath = `${backupPath}.partial`;
  const source = new DatabaseSync(dbPath, { readOnly: true, timeout: 5_000 });
  try {
    source.prepare("VACUUM INTO ?").run(partialPath);
  } finally {
    source.close();
  }
  const copy = new DatabaseSync(partialPath, { readOnly: true });
  try {
    const check = copy.prepare("PRAGMA integrity_check").get()?.integrity_check;
    if (check !== "ok")
      throw new Error(`The database backup failed its integrity check: ${String(check)}`);
  } finally {
    copy.close();
  }
  await NodeFSP.chmod(partialPath, 0o600);
  await NodeFSP.rename(partialPath, backupPath);
  return backupPath;
}

/**
 * A launcher from before 0.15 accepts only a runtime staged in its own home, so this stages one
 * there, backs the database up beside the home, and hands `service install` to a transient unit
 * that outlives the legacy unit it stops. Undefined when no such service holds `baseDir`.
 */
export async function updateLegacyService(input: {
  readonly userHome: string;
  readonly baseDir: string;
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly legacyServiceUnits: ReadonlyArray<{ readonly path: string }>;
  readonly logPath: string;
  readonly run: (command: string, args: ReadonlyArray<string>) => Promise<number>;
  readonly now?: () => Date;
}): Promise<{ readonly home: string; readonly backupPath?: string } | undefined> {
  const home = defaultHomeOf(input.userHome);
  const baseDir = await realPath(input.baseDir);
  if (input.platform !== "linux" || baseDir === (await realPath(home))) return undefined;
  const held = await serviceOwnerOf({
    baseDir,
    serviceUnits: [],
    legacyServiceUnits: input.legacyServiceUnits,
    version: input.version,
    // Only a legacy unit matters here, which the install mark never names.
    now: 0,
  });
  if (held !== "legacy") return undefined;

  const source = NodePath.join(home, "runtime", "versions", input.version);
  const target = NodePath.join(baseDir, "runtime", "versions", input.version);
  if (!(await runtimeReady(target, input.version))) {
    if (!(await runtimeReady(source, input.version))) {
      throw new Error(`The t3@${input.version} runtime is not unpacked in ${home}.`);
    }
    await NodeFSP.cp(source, target, {
      recursive: true,
      force: true,
      filter: (path) => NodePath.basename(path) !== ".install-complete",
    });
    await NodeFSP.writeFile(NodePath.join(target, ".install-complete"), input.version);
  }

  const dbPath = NodePath.join(baseDir, "userdata", "statev2.sqlite");
  // oxlint-disable-next-line effecttsgo/global-date -- a plain async helper names its backup outside Effect.
  const stamp = (input.now?.() ?? new Date()).toISOString().replaceAll(":", "-");
  const backupPath = NodeFS.existsSync(dbPath)
    ? await backupLegacyDatabase(
        dbPath,
        NodePath.join(NodePath.dirname(baseDir), `${NodePath.basename(baseDir)}-backups`),
        `statev2-before-${input.version}-${stamp}.sqlite`,
      )
    : undefined;

  const exitCode = await input.run("systemd-run", [
    "--user",
    "--collect",
    "--quiet",
    `--property=StandardOutput=append:${input.logPath}`,
    `--property=StandardError=append:${input.logPath}`,
    `--setenv=${SERVICE_UNIT_ENV}=`,
    NodePath.join(target, "t3"),
    "service",
    "install",
    "--base-dir",
    // systemd expands $VAR in arguments (not in the executable path).
    baseDir.replaceAll("$", () => "$$"),
  ]);
  if (exitCode !== 0) throw new Error(`systemd-run exited with code ${exitCode}.`);
  return backupPath === undefined ? { home } : { home, backupPath };
}

const runCommand = (command: string, args: ReadonlyArray<string>) =>
  new Promise<number>((resolve) => {
    const child = NodeChildProcess.spawn(command, args, { stdio: ["ignore", "ignore", "inherit"] });
    child.once("error", () => resolve(127));
    child.once("exit", (code) => resolve(code ?? 1));
  });

/**
 * Prints the home the service moves to after handing a legacy service's update to a transient
 * unit. Exits 1 when no legacy service holds the home, and 2 when the update could not start.
 */
const updateLegacyServiceCommand = Command.make("update-legacy-service", {
  baseDir: Argument.String("base-dir"),
  logFile: Argument.String("log-file"),
}).pipe(
  Command.withHandler(({ baseDir, logFile }) =>
    Effect.promise(async () => {
      try {
        const result = await updateLegacyService({
          userHome: NodeOS.homedir(),
          baseDir,
          version: packageJson.version,
          // oxlint-disable-next-line t3code/no-global-process-runtime -- the SSH helper runs outside the Effect runtime's platform services.
          platform: process.platform,
          legacyServiceUnits: await defaultServiceUnits(undefined, true),
          logPath: logFile,
          run: runCommand,
        });
        if (result === undefined) process.exitCode = 1;
        else process.stdout.write(result.home);
      } catch (cause) {
        process.stderr.write(
          `Could not update the legacy Ahrena Code service: ${cause instanceof Error ? cause.message : String(cause)}\n`,
        );
        process.exitCode = 2;
      }
    }),
  ),
);

/** Prints `update`, `current`, `legacy` (an older Ahrena unit name) or `installing` for a boot service that serves this home, or exits 1. */
const serviceOwner = Command.make("service-owner", {
  baseDir: Argument.String("base-dir"),
}).pipe(
  Command.withHandler(({ baseDir }) =>
    Effect.promise(async () => {
      const owner = await serviceOwnerOf({
        baseDir,
        serviceUnits: await defaultServiceUnits(),
        legacyServiceUnits: await defaultServiceUnits(undefined, true),
        version: packageJson.version,
        now: Date.now(),
      });
      if (owner === undefined) process.exitCode = 1;
      else process.stdout.write(owner);
    }),
  ),
);

/** Prints the home to serve from: ~/.ahrena-code after moving ~/.t3 there, or ~/.t3 while its service holds it. */
const resolveHome = Command.make("resolve-home").pipe(
  Command.withHandler(() =>
    Effect.promise(async () => {
      const userHome = NodeOS.homedir();
      const home = await Promise.all([defaultServiceUnits(), defaultServiceUnits(undefined, true)])
        .then(([serviceUnits, legacyServiceUnits]) =>
          resolveDefaultServiceHome({ userHome, serviceUnits, legacyServiceUnits }),
        )
        .catch((cause: unknown) => {
          process.stderr.write(
            `Could not move the legacy Ahrena Code home: ${cause instanceof Error ? cause.message : String(cause)}\n`,
          );
          return undefined;
        });
      process.stdout.write(home ?? defaultHomeOf(userHome));
    }),
  ),
);

export const sshHelperCommand = Command.make("__ssh-helper").pipe(
  Command.unlisted,
  Command.withSubcommands([
    pickPort,
    waitReady,
    runtimePort,
    updateRemaining,
    homeOwned,
    keepServer,
    resolveHome,
    serviceOwner,
    updateLegacyServiceCommand,
  ]),
);
