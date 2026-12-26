import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { legacyOwnerStartTimeCommand } from "../legacyServerOwner.ts";
import { APP_SERVER, type CommandOutput } from "./CodexThreadHolder.ts";

/** One of this server's Codex app-server connections, as far as writer locks go. */
export interface CodexOwnSession {
  readonly pid: number | undefined;
  /** Lets go of the native thread unless this connection is still working in it. */
  readonly release: (nativeThreadId: string) => Effect.Effect<void>;
}

// The start time tells a process apart from a later one that was given its pid.
const ProcessIdentity = Schema.Struct({
  pid: Schema.Int.check(Schema.isGreaterThan(1)),
  startedAt: Schema.NonEmptyString,
});
const AppServerRecord = Schema.fromJsonString(
  Schema.Struct({ ...ProcessIdentity.fields, owner: ProcessIdentity }),
);
const decodeRecord = Schema.decodeUnknownOption(AppServerRecord);
const encodeRecord = Schema.encodeEffect(AppServerRecord);

/**
 * The Codex app-servers of every Codex instance: the live connections, so a thread can move between
 * them, and a record on disk of what was spawned, so one left by an earlier run can be stopped.
 */
export class CodexAppServers extends Context.Reference<{
  readonly sessions: Set<CodexOwnSession>;
  /** Records a spawned app-server, and returns how to forget it once it is gone. */
  readonly record: (pid: number, run: CommandOutput) => Effect.Effect<Effect.Effect<void>>;
  /** Stops `pid` if it is provably an app-server whose server is gone. */
  readonly stopOrphan: (pid: number, run: CommandOutput) => Effect.Effect<boolean>;
} | null>("ahrena-code/provider/CodexAppServers", { defaultValue: () => null }) {}

export const make = Effect.fn("CodexAppServers.make")(function* (options: {
  readonly directory: string;
  readonly signal?: (pid: number, signal: NodeJS.Signals | 0) => void;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const signal = options.signal ?? ((pid, name) => void process.kill(pid, name));
  const sessions = new Set<CodexOwnSession>();

  const isAlive = (pid: number) => {
    try {
      signal(pid, 0);
      return true;
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "EPERM";
    }
  };
  // The process can exit between the check and the signal.
  const send = (pid: number, name: NodeJS.Signals) =>
    Effect.sync(() => {
      try {
        signal(pid, name);
      } catch {
        // ESRCH: it is already gone, which is what was wanted.
      }
    });
  // Empty when the command fails or stalls: what it would have said is unknown.
  const read = (run: CommandOutput, command: string, args: ReadonlyArray<string>, env = {}) =>
    run(command, args, env).pipe(
      Effect.map((output) => output.trim()),
      Effect.orElseSucceed(() => ""),
      Effect.timeoutOption("2 seconds"),
      Effect.map(Option.getOrElse(() => "")),
    );
  // None means unreadable, not gone: only `isAlive` says a process is gone.
  const startedAt = (pid: number, run: CommandOutput) => {
    const { command, args, env } = legacyOwnerStartTimeCommand(pid, platform, {});
    return read(run, command, args, env).pipe(
      Effect.map((output) => (output ? Option.some(output) : Option.none())),
    );
  };
  // Gone, or its pid now belongs to a process that started at another time.
  const isProvablyGone = (
    identity: { readonly pid: number; readonly startedAt: string },
    current: Option.Option<string>,
  ) => !isAlive(identity.pid) || Option.exists(current, (value) => value !== identity.startedAt);
  const fileOf = (pid: number) => path.join(options.directory, `${pid}.json`);
  const forget = (pid: number) => Effect.ignore(fileSystem.remove(fileOf(pid)));

  const records = Effect.gen(function* () {
    const names = yield* fileSystem
      .readDirectory(options.directory)
      .pipe(Effect.orElseSucceed((): Array<string> => []));
    const found = yield* Effect.forEach(names, (name) =>
      fileSystem.readFileString(path.join(options.directory, name)).pipe(
        Effect.map(decodeRecord),
        Effect.orElseSucceed(() => Option.none()),
      ),
    );
    // A half-written or unknown file authorizes nothing and is left alone.
    return found.flatMap(Option.toArray);
  });

  for (const entry of yield* records) {
    if (!isAlive(entry.pid)) yield* forget(entry.pid);
  }

  const record = Effect.fn("CodexAppServers.record")(function* (pid: number, run: CommandOutput) {
    // Windows cannot say who holds a lock, so nothing there is ever stopped.
    if (platform === "win32") return Effect.void;
    const appServerStartedAt = yield* startedAt(pid, run);
    const ownerStartedAt = yield* startedAt(process.pid, run);
    if (Option.isNone(appServerStartedAt) || Option.isNone(ownerStartedAt)) return Effect.void;
    yield* encodeRecord({
      pid,
      startedAt: appServerStartedAt.value,
      owner: { pid: process.pid, startedAt: ownerStartedAt.value },
    }).pipe(
      Effect.tap(() => fileSystem.makeDirectory(options.directory, { recursive: true })),
      Effect.flatMap((encoded) => fileSystem.writeFileString(fileOf(pid), encoded)),
      Effect.catch((error) =>
        Effect.logWarning("Failed to record a Codex app-server.", { pid, errorTag: error._tag }),
      ),
    );
    return forget(pid);
  });

  const stopOrphan = Effect.fn("CodexAppServers.stopOrphan")(function* (
    pid: number,
    run: CommandOutput,
  ) {
    if (platform === "win32") return false;
    const live = [];
    for (const entry of yield* records) {
      const current = yield* startedAt(entry.pid, run);
      if (isProvablyGone(entry, current)) yield* forget(entry.pid);
      else if (Option.isSome(current)) live.push(entry);
    }
    let recorded = live.find((entry) => entry.pid === pid);
    if (recorded === undefined) {
      // An npm install runs the native app-server under the process that was spawned.
      const line = yield* read(run, "ps", ["-ww", "-o", "ppid=,command=", "-p", String(pid)]);
      const child = /^(\d+)\s+(.*)$/u.exec(line);
      if (child === null || !APP_SERVER.test(child[2]!)) return false;
      recorded = live.find((entry) => entry.pid === Number(child[1]));
    }
    if (recorded === undefined) return false;
    // While its server may be running, it is that server's to stop.
    const owner = yield* startedAt(recorded.owner.pid, run);
    if (!isProvablyGone(recorded.owner, owner)) return false;
    if ([...sessions].some((session) => session.pid === recorded.pid)) return false;
    const target = yield* startedAt(pid, run);
    if (Option.isNone(target)) return false;

    const fields = { pid, recordedPid: recorded.pid, ownerPid: recorded.owner.pid };
    let forced = false;
    let stopped = false;
    yield* send(pid, "SIGTERM");
    yield* Effect.gen(function* () {
      for (let waited = 0; waited < 30 && isAlive(pid); waited++) {
        yield* Effect.sleep("100 millis");
      }
      if (isAlive(pid)) {
        const current = yield* startedAt(pid, run);
        // Unreadable: it may still hold the lock, so the record stays for another try.
        if (Option.isNone(current)) return;
        // Node has no pidfd, so only this last read guards the signal against a reused pid.
        if (current.value === target.value) {
          yield* send(pid, "SIGKILL");
          forced = true;
        }
      }
      stopped = true;
      yield* forget(recorded.pid);
    }).pipe(
      // A signal was sent, so it is on record even if the caller gave up waiting.
      Effect.ensuring(
        Effect.suspend(() =>
          stopped
            ? Effect.logInfo("Stopped an orphaned Codex app-server", { ...fields, forced })
            : Effect.logWarning(
                "Signalled a Codex app-server without confirming it stopped",
                fields,
              ),
        ),
      ),
    );
    return stopped;
  });

  return { sessions, record, stopOrphan };
});

export const layer = Layer.effect(
  CodexAppServers,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    return yield* make({ directory: path.join(stateDir, "codex-app-servers") });
  }),
);
