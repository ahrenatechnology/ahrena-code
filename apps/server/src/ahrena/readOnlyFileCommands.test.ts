import { describe, expect, it } from "vite-plus/test";

import { FILE_COMMANDS } from "./readOnlyFileCommands.ts";
import type { ReadPolicy } from "./readRoots.ts";

// Paths under `/ok/` are readable; the rest is not. Nothing here touches the file system.
const policy = (readsCwd: boolean): ReadPolicy => ({
  readsCwd,
  canRead: (word) => word.startsWith("/ok/"),
});

const run = (name: string, args: ReadonlyArray<string>, readsCwd = true): boolean =>
  FILE_COMMANDS.get(name)?.(args, policy(readsCwd)) ?? false;

describe("file commands", () => {
  it("lists exactly the closed set of readers", () => {
    expect([...FILE_COMMANDS.keys()].toSorted()).toEqual(["cat", "head", "ls", "tail", "wc"]);
  });

  it("has no grep and no rg: neither is a reader", () => {
    expect(FILE_COMMANDS.has("grep")).toBe(false);
    expect(FILE_COMMANDS.has("rg")).toBe(false);
  });

  it.each([["TODO", "/ok/a"], ["-e", "x", "/ok/a"], ["--files", "/ok/a"], []])(
    "refuses rg %j, whatever its arguments",
    (...args) => {
      expect(run("rg", args)).toBe(false);
    },
  );

  it("does not read the value of an option as a path", () => {
    expect(run("head", ["-n", "5", "/ok/a"])).toBe(true);
    expect(run("head", ["-5", "/ok/a"])).toBe(true);
    expect(run("ls", ["-I", "/etc", "/ok/a"])).toBe(true);
    expect(run("head", ["-n"])).toBe(false);
  });

  it("refuses an option it does not know, and an abbreviation of one it does", () => {
    expect(run("cat", ["--bogus", "/ok/a"])).toBe(false);
    expect(run("cat", ["--show-al", "/ok/a"])).toBe(false);
    expect(run("cat", ["--show-all=1", "/ok/a"])).toBe(false);
  });

  it("reads the working directory when it names no path", () => {
    expect(run("ls", [])).toBe(true);
    expect(run("ls", [], false)).toBe(false);
    expect(run("cat", ["-"], false)).toBe(true);
    expect(run("wc", ["-l"], false)).toBe(true);
  });

  it("reads every word after -- as a path", () => {
    expect(run("cat", ["--", "-n"])).toBe(false);
    expect(run("cat", ["--", "/ok/-n"])).toBe(true);
  });
});
