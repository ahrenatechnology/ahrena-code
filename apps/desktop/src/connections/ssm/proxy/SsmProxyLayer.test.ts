// oxlint-disable effecttsgo/node-builtin-import -- the layer serves a real Unix socket in a temporary base directory
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "../../../app/DesktopEnvironment.ts";
import { DesktopSsm } from "../DesktopSsm.ts";
import { askAgent } from "./SsmProxyClient.ts";
import {
  decodeResponseLine,
  encodeRequestLine,
  type SsmProxyResponse,
} from "./SsmProxyProtocol.ts";
import { layer } from "./SsmProxyLayer.ts";
import { socketLocation } from "./SsmProxySocket.ts";

const uid = process.getuid?.() ?? 0;
const granted: SsmProxyResponse = {
  ok: true,
  session: { SessionId: "s-1", TokenValue: "token", StreamUrl: "wss://ssm.example/x" },
};

const environmentIn = (baseDir: string, platform: string) =>
  Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
    isPackaged: false,
    platform,
    baseDir,
    dirname: "/App/dist-electron",
    appImagePath: Option.none(),
    path: NodePath,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]); // The service has dozens of members and the layer reads only these.

const ssm = Layer.succeed(DesktopSsm, {
  grant: () => Effect.succeed(granted),
} as unknown as DesktopSsm["Service"]); // The layer hands the service's grant to the socket and reads nothing else.

const withBase = <A, E, R>(use: (base: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ssm-layer-"))),
    use,
    (base) => Effect.sync(() => NodeFS.rmSync(base, { recursive: true, force: true })),
  );

describe("#444/AC-7 the app serving the ssm-proxy socket for its whole run", () => {
  it.live(
    "#444/AC-7 answers a request over the socket while the layer lives, then removes it",
    () =>
      withBase((base) =>
        Effect.gen(function* () {
          const { socketPath } = socketLocation({ baseDir: base, uid, tmpRoot: NodeOS.tmpdir() });
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* Layer.build(
                layer.pipe(
                  Layer.provide(
                    Layer.mergeAll(ssm, environmentIn(base, "darwin"), NodeServices.layer),
                  ),
                ),
              );
              const answer = yield* Effect.promise(() =>
                askAgent(
                  socketPath,
                  encodeRequestLine({
                    v: 1,
                    sessionId: "acme",
                    region: "sa-east-1",
                    targetId: "i-0123456789abcdef0",
                    port: 22,
                  }),
                ),
              );
              assert.deepEqual(
                answer.kind === "line" ? decodeResponseLine(answer.line) : null,
                granted,
              );
            }),
          );
          assert.isFalse(NodeFS.existsSync(socketPath));
        }),
      ),
  );

  it.live("#444/AC-7 serves nothing on Windows", () =>
    withBase((base) =>
      Effect.gen(function* () {
        const { socketPath } = socketLocation({ baseDir: base, uid, tmpRoot: NodeOS.tmpdir() });
        yield* Effect.scoped(
          Layer.build(
            layer.pipe(
              Layer.provide(Layer.mergeAll(ssm, environmentIn(base, "win32"), NodeServices.layer)),
            ),
          ),
        );
        assert.isFalse(NodeFS.existsSync(socketPath));
      }),
    ),
  );

  it.live("#444/AC-7 logs why the socket is not served, as a reason and nothing else", () =>
    withBase((base) =>
      Effect.gen(function* () {
        const { directory } = socketLocation({ baseDir: base, uid, tmpRoot: NodeOS.tmpdir() });
        NodeFS.mkdirSync(NodePath.dirname(directory), { recursive: true });
        NodeFS.writeFileSync(directory, "");
        const logged: Array<Record<string, unknown>> = [];
        const capture = Logger.make<unknown, void>((options) => {
          logged.push({
            message: String(options.message),
            ...options.fiber.getRef(References.CurrentLogAnnotations),
          });
        });
        yield* Effect.scoped(
          Layer.build(
            layer.pipe(
              Layer.provide(Layer.mergeAll(ssm, environmentIn(base, "darwin"), NodeServices.layer)),
              Layer.provide(Logger.layer([capture], { mergeWithExisting: false })),
            ),
          ),
        );
        const entry = logged.find(
          (line) => line.message === "the ssm-proxy socket is not being served",
        );
        assert.equal(entry?.reason, "missing");
        assert.notInclude(JSON.stringify(entry), directory);
      }),
    ),
  );
});
