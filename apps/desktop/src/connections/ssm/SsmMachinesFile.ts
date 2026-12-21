import {
  DESKTOP_SSM_MACHINE_LABEL_MAX_LENGTH,
  DesktopSsmLabel,
  PortSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export interface MachineCommand {
  readonly argv: ReadonlyArray<string>;
  /** Null when the file gives none: the step keeps its own limit. */
  readonly timeoutSeconds: number | null;
}

export interface MachineEntry {
  readonly id: string;
  readonly label: string;
  readonly port: number;
  readonly start: MachineCommand & { readonly timeoutSeconds: number };
  readonly stop: MachineCommand | null;
  readonly cloudProfile: string | null;
}

export type MachinesFileProblem =
  | "unreadable"
  | "too-large"
  | "not-json"
  | "bad-shape"
  | "bad-entry";

export type MachinesFileReading =
  | { readonly status: "missing" }
  | { readonly status: "invalid"; readonly reason: MachinesFileProblem }
  | {
      readonly status: "ok";
      readonly machines: ReadonlyArray<MachineEntry>;
      /** 0-based indices, in the file's `machines` array, of the entries left out for a label; never the label. */
      readonly skipped: ReadonlyArray<number>;
    };

const MAX_BYTES = 1_000_000;
const DEFAULT_START_TIMEOUT_SECONDS = 180;

const Id = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/));
const Timeout = Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 900 }));
const ArgvItem = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
  Schema.isPattern(/^[^\0]*$/),
);
const Command = Schema.Struct({
  command: Schema.Array(ArgvItem).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  timeoutSeconds: Schema.optionalKey(Timeout),
});
const CloudProfile = Schema.Struct({
  connector: Schema.Literal("aws"),
  profile: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/)),
});
const Connection = Schema.Struct({
  start: Schema.Unknown,
  stop: Schema.optionalKey(Schema.Unknown),
  cloudProfile: Schema.optionalKey(Schema.Unknown),
});
const Entry = Schema.Struct({
  id: Id,
  label: Schema.String,
  port: PortSchema,
  reconnect: Schema.optionalKey(Schema.Unknown),
  connection: Schema.optionalKey(Schema.Unknown),
});
const File = Schema.Struct({ machines: Schema.Array(Schema.Unknown) });

const decodeFile = Schema.decodeUnknownOption(File);
const decodeLabel = Schema.decodeUnknownOption(DesktopSsmLabel);
const decodeEntry = Schema.decodeUnknownOption(Entry);
const decodeCommand = Schema.decodeUnknownOption(Command);
const decodeCloudProfile = Schema.decodeUnknownOption(CloudProfile);
const decodeConnection = Schema.decodeUnknownOption(Connection);

const commandOf = (value: unknown): MachineCommand | null =>
  Option.match(decodeCommand(value), {
    onNone: () => null,
    onSome: (command) => ({
      argv: [...command.command],
      timeoutSeconds: command.timeoutSeconds ?? null,
    }),
  });

const withStartTimeout = (command: MachineCommand | null) =>
  command === null
    ? null
    : { ...command, timeoutSeconds: command.timeoutSeconds ?? DEFAULT_START_TIMEOUT_SECONDS };

/** A `connection`, or a lone `reconnect` read as its start, as the Ahrena Console reads them. */
const connectionOf = (
  entry: typeof Entry.Type,
): Pick<MachineEntry, "start" | "stop" | "cloudProfile"> | null => {
  const connection =
    entry.connection === undefined ? Option.none() : decodeConnection(entry.connection);
  const start = Option.isSome(connection)
    ? withStartTimeout(commandOf(connection.value.start))
    : null;
  if (Option.isSome(connection) && start !== null) {
    const stop = connection.value.stop === undefined ? null : commandOf(connection.value.stop);
    const profile =
      connection.value.cloudProfile === undefined
        ? Option.none()
        : decodeCloudProfile(connection.value.cloudProfile);
    return {
      start,
      stop,
      cloudProfile: Option.isSome(profile) ? profile.value.profile : null,
    };
  }
  const lone = entry.reconnect === undefined ? null : withStartTimeout(commandOf(entry.reconnect));
  return lone === null ? null : { start: lone, stop: null, cloudProfile: null };
};

/**
 * The machines of a machines.json text. A file that does not parse, or has an entry with a bad id,
 * port or shape, lists none: a typo never leaves a half-configured list. A label the wire contract
 * refuses is the exception, as display text: that entry alone is skipped, its index reported.
 */
export function parseMachinesFile(text: string): MachinesFileReading {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { status: "invalid", reason: "not-json" };
  }
  const file = decodeFile(raw);
  if (Option.isNone(file)) return { status: "invalid", reason: "bad-shape" };
  const machines: MachineEntry[] = [];
  const skipped: number[] = [];
  const seen = new Set<string>();
  for (const [index, candidate] of file.value.machines.entries()) {
    const entry = decodeEntry(candidate);
    if (Option.isNone(entry)) return { status: "invalid", reason: "bad-entry" };
    const { id, label, port } = entry.value;
    if (id === "local" || seen.has(id)) return { status: "invalid", reason: "bad-entry" };
    if (label.trim() === "" || Option.isNone(decodeLabel(label))) {
      skipped.push(index);
      continue;
    }
    seen.add(id);
    const connection = connectionOf(entry.value);
    if (connection === null) continue;
    machines.push({
      id,
      label: label.trim().slice(0, DESKTOP_SSM_MACHINE_LABEL_MAX_LENGTH),
      port,
      ...connection,
    });
  }
  return { status: "ok", machines, skipped };
}

/** `~/.ahrena-console/machines.json`, read and never written. */
export const readMachinesFile = Effect.fn("readMachinesFile")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(home, ".ahrena-console", "machines.json");
  const info = yield* fs.stat(file).pipe(Effect.result);
  if (Result.isFailure(info)) {
    return info.failure.reason._tag === "NotFound"
      ? ({ status: "missing" } as const)
      : ({ status: "invalid", reason: "unreadable" } as const);
  }
  if (info.success.type !== "File") return { status: "invalid", reason: "unreadable" } as const;
  if (Number(info.success.size) > MAX_BYTES)
    return { status: "invalid", reason: "too-large" } as const;
  const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  return text === null
    ? ({ status: "invalid", reason: "unreadable" } as const)
    : parseMachinesFile(text);
});
