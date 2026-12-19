// @effect-diagnostics nodeBuiltinImport:off - the probe connects to a loopback port with a bare socket
import * as NodeNet from "node:net";

import type { DesktopSsmPortView } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export class SsmPortProbeError extends Schema.TaggedError<SsmPortProbeError>()(
  "SsmPortProbeError",
  { operation: Schema.Literals(["free-port"]) },
) {
  override get message(): string {
    return `The port probe could not complete (${this.operation}).`;
  }
}

export interface SsmPortOutcome {
  readonly probe: DesktopSsmPortView["probe"];
  readonly holder: string | null;
}

/** What the Mac side of a tunnel looks like from here: who answers on a local port. */
export class SsmPortProbe extends Context.Service<
  SsmPortProbe,
  {
    /** `owned` is true while this app's own tunnel process lives. */
    readonly probe: (port: number, owned: boolean) => Effect.Effect<SsmPortOutcome>;
    readonly freePort: Effect.Effect<number, SsmPortProbeError>;
  }
>()("@t3tools/desktop/connections/ssm/SsmPortProbe") {}

/** A connection that closes within this long was accepted by a forward with nothing behind it. */
const CLOSE_WINDOW = "300 millis";
const HOLDER_MAX_CHARS = 40;

type Reached = "open" | "closed" | "refused";

/** A loopback connect settles at once: it is refused, or it stays open, or the far side closes. */
const reach = (port: number): Effect.Effect<Reached> =>
  Effect.callback<Reached>((resume) => {
    const socket = NodeNet.connect({ host: "127.0.0.1", port });
    let connected = false;
    socket.once("connect", () => {
      connected = true;
    });
    socket.once("close", () => resume(Effect.succeed(connected ? "closed" : "refused")));
    socket.on("error", () => undefined);
    return Effect.sync(() => socket.destroy());
  }).pipe(
    Effect.timeoutOrElse({ duration: CLOSE_WINDOW, orElse: () => Effect.succeed<Reached>("open") }),
  );

export interface SsmPortProbeOptions {
  /** The process holding a local port, by name. Best effort. */
  readonly holderOf: (port: number) => Effect.Effect<string | null>;
}

export const makeSsmPortProbe = (options: SsmPortProbeOptions): SsmPortProbe["Service"] => ({
  probe: Effect.fn("SsmPortProbe.probe")(function* (port, owned) {
    const reached = yield* reach(port);
    if (reached === "refused") return { probe: "outside", holder: null };
    if (!owned) return { probe: "busy", holder: yield* options.holderOf(port) };
    return { probe: reached === "open" ? "responding" : "unanswered", holder: null };
  }),
  freePort: Effect.callback<number, SsmPortProbeError>((resume) => {
    const server = NodeNet.createServer();
    server.once("error", () =>
      resume(Effect.fail(new SsmPortProbeError({ operation: "free-port" }))),
    );
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resume(Effect.succeed(port)));
    });
  }),
});

const lsofHolder =
  (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  (port: number): Effect.Effect<string | null> =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fc"], {
            stdin: "ignore",
            killSignal: "SIGTERM",
            forceKillAfter: "1 second",
          }),
        );
        const [output] = yield* Effect.all(
          [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
          { concurrency: "unbounded" },
        );
        const name = output
          .split("\n")
          .find((line) => line.startsWith("c"))
          ?.slice(1)
          .trim();
        return name === undefined || name === "" ? null : name.slice(0, HOLDER_MAX_CHARS);
      }),
    ).pipe(
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => null),
    );

export const layer = Layer.effect(
  SsmPortProbe,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return makeSsmPortProbe({ holderOf: lsofHolder(spawner) });
  }),
);
