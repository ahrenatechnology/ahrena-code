import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { TunnelSpec } from "./SsmTunnelSpec.ts";

export class SsmTunnelProcessError extends Schema.TaggedError<SsmTunnelProcessError>()(
  "SsmTunnelProcessError",
  { reason: Schema.Literals(["spawn-failed"]) },
) {
  override get message(): string {
    return `The tunnel process could not run (${this.reason}).`;
  }
}

export interface RunTunnelInput {
  readonly spec: TunnelSpec;
  /** The role credentials: they reach the child through its environment and nowhere else. */
  readonly credentials: Readonly<Record<string, Redacted.Redacted<string> | string>>;
  /** Every chunk the child writes, from both of its output streams. */
  readonly onOutput: (chunk: Uint8Array) => void;
}

/** The app's own environment, read outside the Effect code, without any `AWS_*` variable. */
const environmentWithoutAws = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).flatMap(([name, value]) =>
      value === undefined || name.startsWith("AWS_") ? [] : [[name, value] as const],
    ),
  );

/**
 * Runs the tunnel command until it exits and returns its exit code. The child leads its own
 * process group, so interrupting this effect, or closing the scope it runs in, signals the whole
 * tree the plugin started and waits for it to end.
 */
export const runTunnelProcess = (
  input: RunTunnelInput,
): Effect.Effect<number, SsmTunnelProcessError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make(input.spec.command, input.spec.args, {
          stdin: "ignore",
          env:
            input.spec.inheritEnv === "without-aws"
              ? { ...environmentWithoutAws(), ...input.spec.env }
              : { ...input.credentials, ...input.spec.env },
          extendEnv: input.spec.inheritEnv !== "without-aws",
          killSignal: "SIGTERM",
          forceKillAfter: "3 seconds",
        }),
      );
      const drain = (output: Stream.Stream<Uint8Array, unknown>) =>
        output.pipe(
          Stream.runForEach((chunk) => Effect.sync(() => input.onOutput(chunk))),
          Effect.ignore,
        );
      const [, , exit] = yield* Effect.all(
        [drain(child.stdout), drain(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      return Number(exit);
    }),
  ).pipe(
    // oxlint-disable-next-line t3code/require-error-cause -- a spawn failure echoes the command and its environment, so only the reason is kept
    Effect.mapError(() => new SsmTunnelProcessError({ reason: "spawn-failed" })),
  );
