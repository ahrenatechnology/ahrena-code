import type { DesktopSsmReason } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { keepsTail, outputTail, reasonFromBytes, type LocalNames } from "./SsmConnectionState.ts";

export interface MachineRunInput {
  readonly argv: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeout: Duration.Input;
  /** Taken out of the lines an unexplained failure keeps. */
  readonly known?: LocalNames;
}

export type MachineRunOutcome =
  | {
      readonly status: "exited";
      readonly exitCode: number;
      readonly reason: DesktopSsmReason | null;
      /** Redacted last lines, only when the reason `keepsTail`. */
      readonly outputTail?: ReadonlyArray<string>;
    }
  | { readonly status: "timed-out" }
  | { readonly status: "spawn-failed" };

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const LATE_OUTPUT = "1 second";
const APP_VARIABLES = ["T3CODE_", "AHRENA_CODE_", "ELECTRON_"] as const;

/** The app's environment minus its own variables: a machine command is the person's, not the app's. */
export const machineEnvironment = (
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(source).flatMap(([name, value]) =>
      value === undefined || APP_VARIABLES.some((prefix) => name.startsWith(prefix))
        ? []
        : [[name, value] as const],
    ),
  );

const joined = (chunks: ReadonlyArray<Uint8Array>, size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
};

/**
 * A timeout, a cancel or a non-zero exit signals the child's process group; an exit 0 releases it,
 * because `ssh -f` leaves its tunnel behind. Only the exit status is waited on, never the end of
 * the output, which a background child keeps open. The output is searched for a reason, then dropped;
 * only a run whose reason `keepsTail` keeps its redacted last lines.
 */
export const runMachineCommand = Effect.fn("SsmMachineRun.runMachineCommand")(
  function* (input: MachineRunInput) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const [command, ...args] = input.argv;
    const child = yield* spawner.spawn(
      ChildProcess.make(command ?? "", args, {
        cwd: input.cwd,
        env: input.env,
        extendEnv: false,
        stdin: "ignore",
        detached: true,
        killSignal: "SIGTERM",
        forceKillAfter: "5 seconds",
      }),
    );
    const chunks: Uint8Array[] = [];
    let size = 0;
    const collect = (chunk: Uint8Array) =>
      Effect.sync(() => {
        chunks.push(chunk);
        size += chunk.length;
        while (size > MAX_OUTPUT_BYTES && chunks.length > 1) size -= chunks.shift()?.length ?? 0;
      });
    const drain = (output: Stream.Stream<Uint8Array, unknown>) =>
      output.pipe(Stream.runForEach(collect), Effect.ignore);
    const drains = yield* Effect.forkChild(
      Effect.all([drain(child.stdout), drain(child.stderr)], {
        concurrency: "unbounded",
        discard: true,
      }),
    );
    const exitCode = Number(yield* child.exitCode);
    if (exitCode === 0) {
      yield* Effect.ignore(child.unref);
      yield* Fiber.interrupt(drains);
      return { status: "exited", exitCode, reason: null } as const;
    }
    yield* Fiber.join(drains).pipe(Effect.timeoutOption(LATE_OUTPUT));
    const output = joined(chunks, size);
    chunks.length = 0;
    const reason = reasonFromBytes(output, 0, exitCode);
    return keepsTail(reason)
      ? ({
          status: "exited",
          exitCode,
          reason,
          outputTail: outputTail(output, 0, input.known),
        } as const)
      : ({ status: "exited", exitCode, reason } as const);
  },
  Effect.scoped,
  (effect, input) =>
    effect.pipe(
      Effect.timeoutOption(Duration.fromInputUnsafe(input.timeout)),
      Effect.map((outcome) =>
        Option.getOrElse(outcome, (): MachineRunOutcome => ({ status: "timed-out" })),
      ),
      Effect.orElseSucceed((): MachineRunOutcome => ({ status: "spawn-failed" })),
    ),
);
