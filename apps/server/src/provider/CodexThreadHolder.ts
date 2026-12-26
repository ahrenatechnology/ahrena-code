import type { OrchestrationV2ProviderThreadHolder } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";

/** Runs a command and returns its stdout. */
export type CommandOutput = (
  command: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<string, PlatformError.PlatformError>;

export const UNKNOWN_THREAD_HOLDER: OrchestrationV2ProviderThreadHolder = {
  clientKind: "unknown",
  pid: null,
  processName: null,
  since: null,
};

/** One of this server's Codex app-server connections, as far as writer locks go. */
export interface CodexOwnSession {
  readonly pid: number | undefined;
  /** Lets go of the native thread unless this connection is still working in it. */
  readonly release: (nativeThreadId: string) => Effect.Effect<void>;
}

/**
 * The live app-server connections of every Codex instance. A thread resumed on one must first be
 * let go by any other, or Codex refuses it as if a stranger held it.
 */
export const CodexOwnSessions = Context.Reference<Set<CodexOwnSession>>(
  "t3/provider/CodexOwnSessions",
  { defaultValue: () => new Set() },
);

type ClientKind = OrchestrationV2ProviderThreadHolder["clientKind"];

// The id becomes part of a path.
const NATIVE_THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const CHATGPT_APP = /[\\/](?:ChatGPT|Codex)\.app[\\/]/u;
const IDE =
  /[\\/]\.(?:vscode|vscode-insiders|vscode-server|cursor|cursor-server|windsurf)[\\/]extensions[\\/]|[\\/]JetBrains[\\/]/u;
const CODEX_EXECUTABLE = /(?:^|[\\/])codex(?:\.js)?(?:\s|$)/u;
const APP_SERVER = /\sapp-server(?:\s|$)/u;
// How this server launches an app-server; see codexLaunchArgs.
const AHRENA_LAUNCH_MARKER = "thread_unload_delay_secs=0";
// The app bundle or the executable itself; a path that only mentions Ahrena proves nothing.
const AHRENA_PARENT = /Ahrena Code[^\\/]*\.app[\\/]|^(?:\S*[\\/])?ahrena(?:-code)?(?:\s|$)/iu;

/**
 * Names the client that runs `command`. `ancestors` are the command lines of its parents, nearest
 * first; an orphan has none.
 */
export function classifyCodexHolder(command: string, ancestors: ReadonlyArray<string>): ClientKind {
  if (CHATGPT_APP.test(command)) return "chatgpt_app";
  if (IDE.test(command)) return "ide";
  if (APP_SERVER.test(command)) {
    // An app-server left by an earlier run of this server is orphaned or still under it. Other
    // T3 Code builds launch theirs the same way, so the marker alone proves nothing.
    if (
      command.includes(AHRENA_LAUNCH_MARKER) &&
      (ancestors.length === 0 || ancestors.some((parent) => AHRENA_PARENT.test(parent)))
    ) {
      return "ahrena_code";
    }
    // The CLI's background daemon.
    return /--listen\s+unix:/u.test(command) ? "codex_cli" : "unknown";
  }
  return CODEX_EXECUTABLE.test(command) ? "codex_cli" : "unknown";
}

/** `ps` elapsed time, `[[dd-]hh:]mm:ss`, which unlike its start time does not vary by locale. */
function parseElapsedMs(elapsed: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/u.exec(elapsed);
  if (match === null) return undefined;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return (((days! * 24 + hours!) * 60 + minutes!) * 60 + seconds!) * 1000;
}

/**
 * Reads who holds a Codex thread's writer lock. The lock file is empty and held with an OS file
 * lock, so the holder is the process that has it open. Anything that cannot be read stays null.
 * Windows offers no way to ask without a third-party tool.
 */
export const readCodexThreadHolder = Effect.fn("CodexThreadHolder.read")(
  function* (input: {
    readonly codexHome: string;
    readonly nativeThreadId: string;
    /** App-servers this server spawned, other than the one that was refused. */
    readonly ownPids: ReadonlySet<number>;
    readonly refusedPid: number;
    readonly run: CommandOutput;
    readonly fileSystem: FileSystem.FileSystem;
  }) {
    const platform = yield* HostProcess.Platform;
    if (platform === "win32" || !NATIVE_THREAD_ID.test(input.nativeThreadId)) {
      return UNKNOWN_THREAD_HOLDER;
    }
    const { fileSystem } = input;
    const lockPath = `${input.codexHome}/thread-writer-locks/${input.nativeThreadId}.lock`;
    const run = (command: string, args: ReadonlyArray<string>) =>
      input.run(command, args).pipe(
        Effect.map((output) => output.trim()),
        Effect.orElseSucceed(() => ""),
      );

    // Linux often lacks lsof, so its open descriptors are read directly.
    const openers =
      platform === "linux"
        ? yield* Effect.gen(function* () {
            const target = yield* fileSystem.realPath(lockPath);
            const pids: Array<number> = [];
            for (const entry of yield* fileSystem.readDirectory("/proc")) {
              if (!/^\d+$/u.test(entry)) continue;
              // Another user's descriptors cannot be listed.
              const descriptors = yield* fileSystem
                .readDirectory(`/proc/${entry}/fd`)
                .pipe(Effect.orElseSucceed(() => []));
              for (const descriptor of descriptors) {
                const link = yield* fileSystem
                  .readLink(`/proc/${entry}/fd/${descriptor}`)
                  .pipe(Effect.orElseSucceed(() => ""));
                if (link === target) {
                  pids.push(Number(entry));
                  break;
                }
              }
            }
            return pids;
          }).pipe(Effect.orElseSucceed((): Array<number> => []))
        : (yield* run("/usr/sbin/lsof", ["-F", "p", "--", lockPath]))
            .split("\n")
            .flatMap((line) => (/^p\d+$/u.test(line) ? [Number(line.slice(1))] : []));
    const pid = openers.find((candidate) => candidate !== input.refusedPid);
    if (pid === undefined) return UNKNOWN_THREAD_HOLDER;

    const describe = (processId: number) =>
      run("ps", ["-ww", "-o", "ppid=,etime=,command=", "-p", String(processId)]).pipe(
        Effect.map((line) => /^(\d+)\s+(\S+)\s+(.*)$/u.exec(line)),
      );
    const holder = yield* describe(pid);
    const executable = yield* run("ps", ["-ww", "-o", "comm=", "-p", String(pid)]);
    const ancestors: Array<string> = [];
    let parent = Number(holder?.[1] ?? 0);
    while (parent > 1 && ancestors.length < 6) {
      const next = yield* describe(parent);
      if (next === null) break;
      ancestors.push(next[3]!);
      parent = Number(next[1]);
    }

    // The lock is newer than both its holder and, unless an earlier one left it behind, its file.
    const elapsedMs = holder === null ? undefined : parseElapsedMs(holder[2]!);
    const startedMs =
      elapsedMs === undefined ? undefined : (yield* Clock.currentTimeMillis) - elapsedMs;
    const lockedMs = yield* fileSystem.stat(lockPath).pipe(
      Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
      Effect.orElseSucceed(() => undefined),
    );
    const known = [startedMs, lockedMs].filter((value) => value !== undefined);
    const name = executable.split(/[\\/]/u).at(-1)!.slice(0, 128);

    return {
      clientKind: input.ownPids.has(pid)
        ? "ahrena_code"
        : holder === null
          ? "unknown"
          : classifyCodexHolder(holder[3]!, ancestors),
      pid,
      processName: name || null,
      since:
        known.length === 0 ? null : DateTime.formatIso(DateTime.makeUnsafe(Math.max(...known))),
    } satisfies OrchestrationV2ProviderThreadHolder;
  },
  Effect.timeoutOption("5 seconds"),
  Effect.map(Option.getOrElse(() => UNKNOWN_THREAD_HOLDER)),
);
