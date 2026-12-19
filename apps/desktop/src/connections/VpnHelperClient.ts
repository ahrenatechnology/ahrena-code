import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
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

const collect = (stdout: Stream.Stream<Uint8Array, unknown>) => {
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

// One client process per request: the request goes in on stdin, one response line comes out.
// The client takes no arguments and reads no environment, so nothing a person typed is ever
// on a command line or in an environment variable.
export const make = (command: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const request = Effect.fn("VpnHelperClient.request")(function* (input: HelperRequest) {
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
        Effect.timeout("20 seconds"),
        Effect.mapError((error) =>
          error instanceof VpnHelperClientError
            ? error
            : new VpnHelperClientError({
                reason: error._tag === "TimeoutError" ? "timeout" : "unreachable",
              }),
        ),
      );
      const line = output.split("\n", 1)[0] ?? "";
      return yield* decodeHelperResponse(line).pipe(
        Effect.mapError(() => new VpnHelperClientError({ reason: "bad-response" })),
      );
    });
    return VpnHelperClient.of({
      request: (input) =>
        request(input).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("The VPN helper client failed.", {
              request: input.type,
              reason: error.reason,
            }),
          ),
        ),
    });
  });

export const layer = (command: string) => Layer.effect(VpnHelperClient, make(command));
