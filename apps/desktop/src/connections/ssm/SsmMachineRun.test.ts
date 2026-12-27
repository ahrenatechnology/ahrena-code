// oxlint-disable effecttsgo/node-builtin-import -- the commands under test are real executables and their processes are real
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { machineEnvironment, runMachineCommand, type MachineRunInput } from "./SsmMachineRun.ts";

const decodeRecord = Schema.decodeUnknownSync(
  Schema.Struct({
    argv: Schema.Array(Schema.String),
    cwd: Schema.String,
    keys: Schema.Array(Schema.String),
  }),
);

const tmpRoot = () => process.env.TMPDIR ?? NodeOS.tmpdir();

const directory = Effect.acquireRelease(
  Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(tmpRoot(), "machine-run-"))),
  (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
);

const script = (dir: string, name: string, body: string) => {
  const file = NodePath.join(dir, name);
  NodeFS.writeFileSync(file, `#!${process.execPath}\n${body}`, { mode: 0o755 });
  return file;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const run = (argv: ReadonlyArray<string>, cwd: string, over: Partial<MachineRunInput> = {}) =>
  runMachineCommand({
    argv,
    cwd,
    env: { PATH: process.env.PATH ?? "" },
    timeout: "20 seconds",
    ...over,
  }).pipe(Effect.provide(NodeServices.layer));

describe("#520/AC-4 running a machine command", () => {
  it("#520/AC-4 drops the app's own variables and keeps the rest", () => {
    assert.deepEqual(
      machineEnvironment({
        PATH: "/bin",
        AWS_PROFILE: "acme",
        T3CODE_HOME: "x",
        AHRENA_CODE_MODE: "y",
        ELECTRON_RUN_AS_NODE: "1",
        EMPTY: undefined,
      }),
      { PATH: "/bin", AWS_PROFILE: "acme" },
    );
  });

  it.live("#520/AC-4 runs the argv as given, with no shell, in the home directory", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* directory;
        const record = NodePath.join(dir, "record.json");
        const file = script(
          dir,
          "probe.js",
          `require("node:fs").writeFileSync(${JSON.stringify(record)}, JSON.stringify({argv: process.argv.slice(2), cwd: process.cwd(), keys: Object.keys(process.env)}));`,
        );
        const outcome = yield* run([file, "$(touch pwned)", "a b", ";"], dir);
        assert.deepEqual(outcome, { status: "exited", exitCode: 0, reason: null });
        const seen = decodeRecord(JSON.parse(NodeFS.readFileSync(record, "utf8")));
        assert.deepEqual(seen.argv, ["$(touch pwned)", "a b", ";"]);
        assert.equal(NodeFS.realpathSync(seen.cwd), NodeFS.realpathSync(dir));
        assert.isFalse(NodeFS.existsSync(NodePath.join(dir, "pwned")));
        assert.deepEqual(
          seen.keys.filter((key) => key !== "PATH" && !key.startsWith("__")),
          [],
        );
      }),
    ),
  );

  it.live(
    "#520/AC-4 an exit 0 returns without waiting for a background child that holds the pipes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* directory;
          const pidFile = NodePath.join(dir, "child.pid");
          const file = script(
            dir,
            "fork.js",
            `const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", detached: false });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
setTimeout(() => process.exit(0), 100);`,
          );
          const outcome = yield* run([file], dir);
          assert.deepEqual(outcome, { status: "exited", exitCode: 0, reason: null });
          const child = Number(NodeFS.readFileSync(pidFile, "utf8"));
          assert.isTrue(alive(child), "an exit 0 leaves the background process alone");
          process.kill(child, "SIGKILL");
        }),
      ),
  );

  it.live(
    "#520/AC-4 a failed run's reason comes from its own output, and the output is not returned",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* directory;
          const file = script(
            dir,
            "fail.js",
            `console.error("An error occurred (TargetNotConnected) when calling StartSession for i-0123456789abcdef0"); process.exit(255);`,
          );
          const outcome = yield* run([file], dir);
          assert.deepEqual(outcome, {
            status: "exited",
            exitCode: 255,
            reason: "ssm-agent-offline",
          });
          assert.notInclude(JSON.stringify(outcome), "i-0123456789abcdef0");
        }),
      ),
  );

  it.live("#520/AC-4 a failed run with no known text is exit-code", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* directory;
        const file = script(dir, "plain.js", `process.exit(7);`);
        assert.deepEqual(yield* run([file], dir), {
          status: "exited",
          exitCode: 7,
          reason: "exit-code",
          outputTail: [],
        });
      }),
    ),
  );

  it.live("#771/AC-2 a failed run with unknown text returns its last lines, redacted", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* directory;
        const file = script(
          dir,
          "odd.js",
          `console.error("something odd in account 111111111111"); process.exit(7);`,
        );
        assert.deepEqual(yield* run([file], dir), {
          status: "exited",
          exitCode: 7,
          reason: "exit-code",
          outputTail: ["something odd in account <account>"],
        });
      }),
    ),
  );

  it.live("#771/AC-2 a failed ProxyCommand returns its last lines, without the known names", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* directory;
        const file = script(
          dir,
          "proxy.js",
          `process.stderr.write("kex_exchange_identification: acme-box\\n"); process.exit(255);`,
        );
        assert.deepEqual(
          yield* run([file], dir, { known: { hosts: ["acme-box"], profiles: [] } }),
          {
            status: "exited",
            exitCode: 255,
            reason: "proxy-command-failed",
            outputTail: ["kex_exchange_identification: <host>"],
          },
        );
      }),
    ),
  );

  it.live("#520/AC-4 a run past its time limit is killed with its group", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* directory;
        const pidFile = NodePath.join(dir, "child.pid");
        const file = script(
          dir,
          "hang.js",
          `const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
setInterval(() => {}, 1000);`,
        );
        const outcome = yield* run([file], dir, { timeout: "500 millis" });
        assert.deepEqual(outcome, { status: "timed-out" });
        const child = Number(NodeFS.readFileSync(pidFile, "utf8"));
        yield* Effect.suspend(() =>
          alive(child) ? Effect.fail("alive" as const) : Effect.void,
        ).pipe(
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the killed group is another OS process with no event to await
          Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 100 }),
        );
      }),
    ),
  );

  it.live("#520/AC-4 a command that cannot be spawned is a spawn failure with no detail", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* directory;
        assert.deepEqual(yield* run([NodePath.join(dir, "missing")], dir), {
          status: "spawn-failed",
        });
      }),
    ),
  );
});
