import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it as effectIt } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import * as CodexAppServers from "./CodexAppServers.ts";

const OWN = "codex app-server -c thread_unload_delay_secs=0";

// A process table: what `ps` reports and what signals do to it.
const makeHost = () => {
  const table = new Map<number, { startedAt: string; ppid: number; command: string }>([
    [process.pid, { startedAt: "Sat Dec 26 10:00:00 2026", ppid: 1, command: "node bin.mjs" }],
    [700, { startedAt: "Sat Dec 26 10:01:00 2026", ppid: 1, command: OWN }],
  ]);
  const signals: Array<string> = [];
  const stubborn = new Set<number>();
  const host = {
    onSignal: () => {},
    table,
    signals,
    stubborn,
    signal: (pid: number, signal: NodeJS.Signals | 0) => {
      if (!table.has(pid)) throw new Error("ESRCH");
      if (signal === 0) return;
      signals.push(`${signal} ${pid}`);
      if (signal === "SIGKILL" || !stubborn.has(pid)) table.delete(pid);
      host.onSignal();
    },
    run: (_command: string, args: ReadonlyArray<string>) => {
      const found = table.get(Number(args[args.indexOf("-p") + 1]));
      return Effect.succeed(
        found === undefined
          ? ""
          : args.includes("lstart=")
            ? `${found.startedAt}\n`
            : `${found.ppid} ${found.command}\n`,
      );
    },
  };
  return host;
};

// The server that recorded the app-server is gone: its pid now belongs to a later start.
const restart = (host: ReturnType<typeof makeHost>) =>
  host.table.set(process.pid, {
    ...host.table.get(process.pid)!,
    startedAt: "Sat Dec 26 11:00:00 2026",
  });

const openRecorded = Effect.fn(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const directory = yield* fileSystem.makeTempDirectoryScoped();
  const host = makeHost();
  const before = yield* CodexAppServers.make({ directory, signal: host.signal });
  yield* Effect.asVoid(before.record(700, host.run));
  const reopen = CodexAppServers.make({ directory, signal: host.signal });
  return { host, reopen, directory, fileSystem };
});

effectIt.layer(NodeServices.layer)("CodexAppServers", (it) => {
  it.effect("#813/AC-2 stops an app-server an earlier run of this server left behind", () =>
    Effect.gen(function* () {
      const { host, reopen, directory, fileSystem } = yield* openRecorded();
      restart(host);
      host.stubborn.add(700);
      const registry = yield* reopen;
      const asked = yield* Deferred.make<void>();
      host.onSignal = () => Deferred.doneUnsafe(asked, Effect.void);
      const stopping = yield* Effect.forkChild(registry.stopOrphan(700, host.run));
      yield* Deferred.await(asked);
      yield* TestClock.adjust("5 seconds");
      assert.isTrue(yield* Fiber.join(stopping));
      assert.deepEqual(host.signals, ["SIGTERM 700", "SIGKILL 700"]);
      assert.deepEqual(yield* fileSystem.readDirectory(directory), []);
    }),
  );

  it.effect("#813/AC-2 stops the recorded app-server's own app-server child", () =>
    Effect.gen(function* () {
      const { host, reopen } = yield* openRecorded();
      host.table.set(701, { startedAt: "Sat Dec 26 10:01:01 2026", ppid: 700, command: OWN });
      restart(host);
      assert.isTrue(yield* (yield* reopen).stopOrphan(701, host.run));
      assert.deepEqual(host.signals, ["SIGTERM 701"]);
    }),
  );

  it.effect("#813/AC-2 signals nothing it cannot prove it left behind", () =>
    Effect.gen(function* () {
      const { host, reopen, directory, fileSystem } = yield* openRecorded();
      // Its server is still running.
      assert.isFalse(yield* (yield* reopen).stopOrphan(700, host.run));
      // Never recorded.
      restart(host);
      host.table.set(800, { startedAt: "Sat Dec 26 10:02:00 2026", ppid: 1, command: OWN });
      assert.isFalse(yield* (yield* reopen).stopOrphan(800, host.run));
      // The pid was reused by another process.
      host.table.set(700, { startedAt: "Sat Dec 26 12:00:00 2026", ppid: 1, command: OWN });
      assert.isFalse(yield* (yield* reopen).stopOrphan(700, host.run));
      assert.deepEqual(host.signals, []);
      assert.deepEqual(yield* fileSystem.readDirectory(directory), []);
    }),
  );
});
