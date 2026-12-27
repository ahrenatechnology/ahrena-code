// oxlint-disable effecttsgo/node-builtin-import -- test fixtures are real files and real processes, outside any Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

import * as HostProcess from "../HostProcess.ts";

/** No candidate directory allows running a program written into it. */
export class ExecutableTempDirUnavailable extends Schema.TaggedError<ExecutableTempDirUnavailable>()(
  "ExecutableTempDirUnavailable",
  { message: Schema.String },
) {}

/**
 * The first of `candidates` in which `canExecute` can run a program. A host can mount the system
 * temporary directory `noexec`, so a later candidate is the suite's own directory.
 */
export const chooseExecutableBase = (
  candidates: ReadonlyArray<string>,
  canExecute: (directory: string) => boolean,
): string => {
  const base = candidates.find(canExecute);
  if (base !== undefined) return base;
  throw new ExecutableTempDirUnavailable({
    message:
      "These tests run fake executables and need a temporary directory where programs can run. " +
      `None of these allows it: ${candidates.join(", ")}. ` +
      "Point TMPDIR at a directory that is not mounted noexec.",
  });
};

const runsPrograms = (directory: string): boolean => {
  let probe: string | undefined;
  try {
    NodeFS.mkdirSync(directory, { recursive: true });
    probe = NodeFS.mkdtempSync(NodePath.join(directory, "exec-probe-"));
    const script = NodePath.join(probe, "probe");
    NodeFS.writeFileSync(script, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    return NodeChildProcess.spawnSync(script).status === 0;
  } catch {
    // A directory that cannot be created or written is one more candidate that does not serve.
    return false;
  } finally {
    if (probe !== undefined) NodeFS.rmSync(probe, { recursive: true, force: true });
  }
};

// The suite's own directory stays short: tests also bind Unix sockets inside it.
const candidates = (): ReadonlyArray<string> => [
  NodeOS.tmpdir(),
  NodePath.join(NodeOS.homedir(), ".cache", "ahrena-code-tests"),
];

let chosenBase: string | undefined;

/** A fresh directory, named with `prefix`, in which a test can write a program and run it. */
export const makeExecutableTempDir = (prefix: string): string => {
  // Windows runs no shebang script, so its temporary directory is kept as it is.
  if (HostProcess.Platform.defaultValue() === "win32")
    return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  chosenBase ??= chooseExecutableBase(candidates(), runsPrograms);
  return NodeFS.mkdtempSync(NodePath.join(chosenBase, prefix));
};
