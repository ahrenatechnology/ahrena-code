// oxlint-disable effecttsgo/node-builtin-import -- the test runs a real file to prove the directory allows it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it, onTestFinished } from "vite-plus/test";

import * as HostProcess from "../HostProcess.ts";

import {
  ExecutableTempDirUnavailable,
  chooseExecutableBase,
  makeExecutableTempDir,
} from "./executableTempDir.ts";

describe("a temporary directory where tests can run programs", () => {
  it("#850/AC-2 keeps the system temporary directory when programs run there", () => {
    expect(chooseExecutableBase(["/tmp", "/home/dev/.cache/tests"], () => true)).toBe("/tmp");
  });

  it("#850/AC-2 falls back to the suite's own directory when the system one is noexec", () => {
    const base = chooseExecutableBase(
      ["/tmp", "/home/dev/.cache/tests"],
      (directory) => directory !== "/tmp",
    );
    expect(base).toBe("/home/dev/.cache/tests");
  });

  it("#850/AC-3 names the requirement and each directory tried when none allows programs", () => {
    const choose = () => chooseExecutableBase(["/tmp", "/home/dev/.cache/tests"], () => false);
    expect(choose).toThrow(ExecutableTempDirUnavailable);
    expect(choose).toThrow(/need a temporary directory where programs can run/);
    expect(choose).toThrow(/\/tmp, \/home\/dev\/\.cache\/tests/);
    expect(choose).toThrow(/TMPDIR/);
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "#850/AC-2 makes a fresh directory in which a written script runs",
    () => {
      const directory = makeExecutableTempDir("executable-probe-test-");
      onTestFinished(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
      const script = NodePath.join(directory, "hello");
      NodeFS.writeFileSync(script, "#!/bin/sh\necho hello\n", { mode: 0o755 });
      expect(NodeChildProcess.execFileSync(script, { encoding: "utf8" })).toBe("hello\n");
    },
  );
});
