import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import {
  decodeHelperResponse,
  encodeHelperRequest,
  type HelperRequest,
  type HelperResponse,
} from "./VpnHelperProtocol.ts";

export type VpnHelperRequest = HelperRequest;

const MAX_OUTPUT_BYTES = 65_536;
const encoder = new TextEncoder();

export class VpnHelperClientError extends Schema.TaggedError<VpnHelperClientError>()(
  "VpnHelperClientError",
  { reason: Schema.Literals(["unreachable", "bad-response", "timeout"]) },
) {
  override get message() {
    return "Could not talk to the VPN helper.";
  }
}

export class VpnHelperClient extends Context.Service<
  VpnHelperClient,
  {
    readonly request: (
      request: HelperRequest,
    ) => Effect.Effect<HelperResponse, VpnHelperClientError>;
  }
>()("@t3tools/desktop/connections/VpnHelperClient") {}

const collect = <E>(stdout: Stream.Stream<Uint8Array, E>) => {
  let bytes = 0;
  return stdout.pipe(
    Stream.mapEffect((chunk) => {
      bytes += chunk.length;
      return bytes > MAX_OUTPUT_BYTES
        ? Effect.fail(new VpnHelperClientError({ reason: "bad-response" }))
        : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.mkString,
  );
};

const isClientError = Schema.is(VpnHelperClientError);

// One client process per request: the request goes in on stdin, one response line comes out.
// The client takes no arguments and reads no environment, so nothing a person typed is ever
// on a command line or in an environment variable.
/** @public */
export const make = Effect.fn("VpnHelperClient.make")(function* (command: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const request = Effect.fn("VpnHelperClient.request")(
    function* (input: HelperRequest) {
      const stdin = Stream.make(encoder.encode(`${encodeHelperRequest(input)}\n`));
      const output = yield* Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make(command, [], {
              env: {},
              extendEnv: false,
              stdin: { stream: stdin, endOnDone: true },
              forceKillAfter: "2 seconds",
            }),
          );
          const [text, , exit] = yield* Effect.all(
            [collect(child.stdout), child.stderr.pipe(Stream.runDrain), child.exitCode],
            { concurrency: "unbounded" },
          );
          if (Number(exit) !== 0) return yield* new VpnHelperClientError({ reason: "unreachable" });
          return text;
        }),
      ).pipe(
        Effect.timeoutOption("20 seconds"),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new VpnHelperClientError({ reason: "timeout" })),
            onSome: Effect.succeed,
          }),
        ),
        Effect.mapError((error) =>
          isClientError(error) ? error : new VpnHelperClientError({ reason: "unreachable" }),
        ),
      );
      const line = output.split("\n", 1)[0] ?? "";
      return yield* decodeHelperResponse(line).pipe(
        // oxlint-disable-next-line t3code/require-error-cause -- a decode failure can echo the helper's reply, so only the reason is kept
        Effect.mapError(() => new VpnHelperClientError({ reason: "bad-response" })),
      );
    },
    (effect, input) =>
      effect.pipe(
        Effect.tapError((error) =>
          Effect.logWarning("The VPN helper client failed.", {
            request: input.type,
            reason: error.reason,
          }),
        ),
      ),
  );
  return VpnHelperClient.of({ request });
});

export const layer = (
  command: string,
): Layer.Layer<VpnHelperClient, never, ChildProcessSpawner.ChildProcessSpawner> =>
  Layer.effect(VpnHelperClient, make(command));

// The client is signed with the app and sits next to the helper in Contents/MacOS.
export const layerFromEnvironment = Layer.unwrap(
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return layer(
      environment.path.resolve(environment.resourcesPath, "..", "MacOS", "vpn-helper-client"),
    );
  }),
);
