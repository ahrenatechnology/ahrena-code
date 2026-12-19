// oxlint-disable effecttsgo/node-builtin-import -- the fake plugin is a real executable and its processes are real
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";

import { runTunnelProcess } from "./SsmTunnelProcess.ts";

const SECRET = "secret-access-key-of-the-role-9f8e7d";
const FAKE_PLUGIN = `#!${process.execPath}
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({
  argv: process.argv.slice(2),
  path: process.env.PATH ?? null,
  accessKey: process.env.AWS_SECRET_ACCESS_KEY ?? null,
  pid: process.pid,
  grandchild: grandchild.pid,
}));
if (process.argv[2] === "exit-3") { console.error("Token has expired"); process.exit(3); }
console.log("READY");
setInterval(() => {}, 1000);
`;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const RecordSchema = Schema.Struct({
  argv: Schema.Array(Schema.String),
  path: Schema.NullOr(Schema.String),
  accessKey: Schema.NullOr(Schema.String),
  pid: Schema.Number,
  grandchild: Schema.Number,
});
type Record = typeof RecordSchema.Type;
const decodeRecord = Schema.decodeUnknownSync(RecordSchema);

const withPlugin = <A, E, R>(use: (plugin: string, record: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ssm-fake-"));
      const plugin = NodePath.join(directory, "session-manager-plugin");
      NodeFS.writeFileSync(plugin, FAKE_PLUGIN, { mode: 0o755 });
      return { directory, plugin, record: NodePath.join(directory, "record.json") };
    }),
    ({ plugin, record }) => use(plugin, record),
    ({ directory }) =>
      Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
  );

const specOf = (plugin: string, record: string, args: ReadonlyArray<string>) => ({
  command: plugin,
  args,
  env: { FAKE_RECORD: record, PATH: "" },
  localPorts: [],
  inheritEnv: "all" as const,
});
const credentials = { AWS_SECRET_ACCESS_KEY: Redacted.make(SECRET) };
const readRecord = (path: string): Record =>
  decodeRecord(JSON.parse(NodeFS.readFileSync(path, "utf8")));

describe("#444/AC-3 the owned process tree", () => {
  it.live(
    "#444/AC-1 #444/AC-2 runs the plugin by its absolute path with an empty PATH and the credentials only in its environment",
    () =>
      withPlugin((plugin, record) =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<void>();
          const fiber = yield* runTunnelProcess({
            spec: specOf(plugin, record, ["session", "sa-east-1"]),
            credentials,
            onOutput: () => Deferred.doneUnsafe(ready, Effect.void),
          }).pipe(Effect.forkChild);
          yield* Deferred.await(ready);
          const seen = readRecord(record);
          assert.equal(seen.path, "");
          assert.equal(seen.accessKey, SECRET);
          assert.notInclude(JSON.stringify(seen.argv), SECRET);
          yield* Fiber.interrupt(fiber);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live("#444/AC-3 interrupting the run stops the plugin and the process it started", () =>
    withPlugin((plugin, record) =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const fiber = yield* runTunnelProcess({
          spec: specOf(plugin, record, ["session"]),
          credentials,
          onOutput: () => Deferred.doneUnsafe(ready, Effect.void),
        }).pipe(Effect.forkChild);
        yield* Deferred.await(ready);
        const { pid, grandchild } = readRecord(record);
        assert.isTrue(alive(pid) && alive(grandchild));
        yield* Fiber.interrupt(fiber);
        assert.isFalse(alive(pid));
        assert.isFalse(alive(grandchild));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("#444/AC-4 a run that exits reports its exit code and what it wrote", () =>
    withPlugin((plugin, record) =>
      Effect.gen(function* () {
        const written: Uint8Array[] = [];
        const code = yield* runTunnelProcess({
          spec: specOf(plugin, record, ["exit-3"]),
          credentials,
          onOutput: (chunk) => written.push(chunk),
        });
        assert.equal(code, 3);
        assert.include(new TextDecoder().decode(Buffer.concat(written)), "Token has expired");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );
});
