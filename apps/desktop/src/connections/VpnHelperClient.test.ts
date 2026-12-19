import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// oxlint-disable effecttsgo/node-builtin-import -- only to stand in for the Path service in one test
import * as NodePath from "node:path";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as Path from "effect/Path";
import * as VpnHelperClient from "./VpnHelperClient.ts";

const encoder = new TextEncoder();
const SECRET = "s3cret-value-for-test";

interface Spawned {
  readonly command: string;
  readonly args: readonly string[];
  stdin: string;
}

function fakeSpawner(
  reply: { stdout: string; exitCode?: number; spawnFails?: boolean },
  spawned: Spawned[],
) {
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (command._tag !== "StandardCommand") {
          return yield* Effect.die("spawn failed");
        }
        const record: Spawned = {
          command: command.command,
          args: command.args.map(String),
          stdin: "",
        };
        spawned.push(record);
        const stdin = command.options.stdin;
        if (typeof stdin === "object" && "stream" in stdin && Stream.isStream(stdin.stream)) {
          record.stdin = yield* stdin.stream.pipe(Stream.decodeText(), Stream.mkString);
        }
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          stdout: Stream.make(encoder.encode(reply.stdout)),
          stderr: Stream.empty,
          all: Stream.empty,
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(reply.exitCode ?? 0)),
          exitStatus: Effect.succeed({
            _tag: "Exited",
            code: ChildProcessSpawner.ExitCode(reply.exitCode ?? 0),
          }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        });
      }),
    ),
  );
}

const run = (
  reply: Parameters<typeof fakeSpawner>[0],
  request: VpnHelperClient.VpnHelperRequest,
) => {
  const spawned: Spawned[] = [];
  const result = Effect.gen(function* () {
    const client = yield* VpnHelperClient.VpnHelperClient;
    return yield* client.request(request).pipe(Effect.result);
  }).pipe(
    Effect.provide(
      VpnHelperClient.layer("/app/vpn-helper-client").pipe(
        Layer.provide(fakeSpawner(reply, spawned)),
      ),
    ),
  );
  return { spawned, result };
};

describe("VpnHelperClient", () => {
  it.effect("sends the request on stdin with no arguments and decodes ok", () =>
    Effect.gen(function* () {
      const { spawned, result } = run(
        { stdout: '{"type":"ok"}\n' },
        { type: "start", profile: Redacted.make(`remote vpn.example ${SECRET}`) },
      );
      const outcome = yield* result;
      assert.strictEqual(outcome._tag, "Success");
      assert.strictEqual(spawned.length, 1);
      assert.strictEqual(spawned[0]?.command, "/app/vpn-helper-client");
      assert.deepStrictEqual(spawned[0]?.args, []);
      assert.strictEqual(spawned[0]?.stdin.endsWith("\n"), true);
      assert.strictEqual(JSON.parse(spawned[0]?.stdin ?? "").type, "start");
    }),
  );

  it.effect("keeps an answer's secrets off the command line", () =>
    Effect.gen(function* () {
      const { spawned, result } = run(
        { stdout: '{"type":"ok"}\n' },
        {
          type: "answer",
          prompt: "auth",
          username: Redacted.make("alice"),
          password: Redacted.make(SECRET),
          challengeResponse: null,
        },
      );
      yield* result;
      assert.strictEqual(spawned[0]?.args.join(" ").includes(SECRET), false);
      const line = JSON.parse(spawned[0]?.stdin ?? "");
      assert.strictEqual(line.password, SECRET);
      assert.strictEqual("challenge_response" in line, false);
    }),
  );

  it.effect("decodes a status with a prompt and a failure code", () =>
    Effect.gen(function* () {
      const { result } = run(
        {
          stdout:
            '{"type":"status","state":"awaiting_input","prompt":{"kind":"auth","challenge":null,"echo":false},"failure":null,"failure_detail":null,"federated":false}\n',
        },
        { type: "status" },
      );
      const outcome = yield* result;
      assert.strictEqual(outcome._tag, "Success");
      if (outcome._tag === "Success" && outcome.success.type === "status") {
        assert.strictEqual(outcome.success.state, "awaiting_input");
        assert.strictEqual(outcome.success.prompt?.kind, "auth");
      }
    }),
  );

  it.effect("returns a helper error as data, with its code", () =>
    Effect.gen(function* () {
      const { result } = run(
        { stdout: '{"type":"error","code":"busy","message":"a session is running"}\n' },
        { type: "stop" },
      );
      const outcome = yield* result;
      assert.strictEqual(outcome._tag, "Success");
      if (outcome._tag === "Success") {
        assert.deepStrictEqual(outcome.success, {
          type: "error",
          code: "busy",
          message: "a session is running",
        });
      }
    }),
  );

  it.effect("fails as unreachable when the client exits non-zero", () =>
    Effect.gen(function* () {
      const { result } = run({ stdout: "", exitCode: 1 }, { type: "status" });
      const outcome = yield* result;
      assert.strictEqual(outcome._tag, "Failure");
      if (outcome._tag === "Failure") assert.strictEqual(outcome.failure.reason, "unreachable");
    }),
  );

  it.effect("fails as bad-response on output that is not the protocol", () =>
    Effect.gen(function* () {
      const { result } = run({ stdout: `not json ${SECRET}\n` }, { type: "status" });
      const outcome = yield* result;
      assert.strictEqual(outcome._tag, "Failure");
      if (outcome._tag === "Failure") {
        assert.strictEqual(outcome.failure.reason, "bad-response");
        assert.strictEqual(JSON.stringify(outcome.failure).includes(SECRET), false);
        assert.strictEqual(outcome.failure.message.includes(SECRET), false);
      }
    }),
  );

  it.effect("fails as bad-response when the output is over the limit", () =>
    Effect.gen(function* () {
      const { result } = run({ stdout: "x".repeat(70_000) }, { type: "status" });
      const outcome = yield* result;
      assert.strictEqual(outcome._tag, "Failure");
      if (outcome._tag === "Failure") assert.strictEqual(outcome.failure.reason, "bad-response");
    }),
  );
});

describe("VpnHelperClient.layerFromEnvironment", () => {
  it.effect("runs the client that sits next to the helper in the app bundle", () =>
    Effect.gen(function* () {
      const spawned: Spawned[] = [];
      const environment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        // The client reads only path and resourcesPath, so the full Path service is not built.
        path: NodePath.posix as unknown as Path.Path,
        resourcesPath: "/Applications/Ahrena Code.app/Contents/Resources",
        // The rest of the environment service is not read by the client under test.
      } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);
      yield* Effect.gen(function* () {
        const client = yield* VpnHelperClient.VpnHelperClient;
        yield* client.request({ type: "status" });
      }).pipe(
        Effect.provide(
          VpnHelperClient.layerFromEnvironment.pipe(
            Layer.provide(
              Layer.mergeAll(environment, fakeSpawner({ stdout: '{"type":"ok"}\n' }, spawned)),
            ),
          ),
        ),
      );
      assert.strictEqual(
        spawned[0]?.command,
        "/Applications/Ahrena Code.app/Contents/MacOS/vpn-helper-client",
      );
    }),
  );
});
