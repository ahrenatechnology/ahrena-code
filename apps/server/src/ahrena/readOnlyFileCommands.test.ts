import { describe, expect, it } from "vite-plus/test";

import { FILE_COMMANDS } from "./readOnlyFileCommands.ts";
import type { ReadPolicy } from "./readRoots.ts";

// Paths under `/ok/` are readable; the rest is not. Nothing here touches the file system.
const policy = (readsCwd: boolean): ReadPolicy => ({
  readsCwd,
  canRead: (word) => word.startsWith("/ok/"),
  isDirectoryOutsideGit: () => false,
});

const run = (name: string, args: ReadonlyArray<string>, readsCwd = true): boolean =>
  FILE_COMMANDS.get(name)?.(args, policy(readsCwd)) ?? false;

describe("file commands", () => {
  it("lists exactly the closed set of readers", () => {
    expect([...FILE_COMMANDS.keys()].toSorted()).toEqual([
      "cat",
      "grep",
      "head",
      "ls",
      "rg",
      "tail",
      "wc",
    ]);
  });

  it("takes the first grep and rg word as the pattern, not as a path", () => {
    expect(run("grep", ["/etc/passwd", "/ok/a"])).toBe(true);
    expect(run("rg", ["/etc/passwd", "/ok/a"])).toBe(true);
    expect(run("grep", ["-e", "x", "/etc/passwd"])).toBe(false);
    expect(run("rg", ["--files", "/etc"])).toBe(false);
    expect(run("grep", [])).toBe(false);
    expect(run("rg", [])).toBe(false);
  });

  it("checks the value of an option that names a file", () => {
    expect(run("grep", ["-f", "/etc/x", "/ok/a"])).toBe(false);
    expect(run("grep", ["-f/ok/p", "/ok/a"])).toBe(true);
    expect(run("grep", ["--file=/etc/x", "/ok/a"])).toBe(false);
    expect(run("grep", ["--exclude-from", "/etc/x", "p", "/ok/a"])).toBe(false);
    expect(run("rg", ["--file", "/etc/x", "/ok/a"])).toBe(false);
  });

  it("does not read the value of an option as a path", () => {
    expect(run("grep", ["-A", "/etc", "p", "/ok/a"])).toBe(true);
    expect(run("grep", ["-A2", "p", "/ok/a"])).toBe(true);
    expect(run("head", ["-n", "5", "/ok/a"])).toBe(true);
    expect(run("head", ["-5", "/ok/a"])).toBe(true);
    expect(run("ls", ["-I", "/etc", "/ok/a"])).toBe(true);
    expect(run("head", ["-n"])).toBe(false);
  });

  it("refuses an option it does not know, and an abbreviation of one it does", () => {
    expect(run("cat", ["--bogus", "/ok/a"])).toBe(false);
    expect(run("cat", ["--show-al", "/ok/a"])).toBe(false);
    expect(run("grep", ["--dir=read", "p", "/ok/a"])).toBe(false);
    expect(run("cat", ["--show-all=1", "/ok/a"])).toBe(false);
  });

  it("allows only read and skip as grep directories values", () => {
    for (const value of ["read", "skip"]) {
      expect(run("grep", ["-d", value, "p", "/ok/a"])).toBe(true);
      expect(run("grep", ["-d" + value, "p", "/ok/a"])).toBe(true);
      expect(run("grep", [`--directories=${value}`, "p", "/ok/a"])).toBe(true);
    }
    for (const value of ["recurse", "rec", "re", ""]) {
      expect(run("grep", ["-d", value, "p", "/ok/a"])).toBe(false);
      expect(run("grep", [`--directories=${value}`, "p", "/ok/a"])).toBe(false);
    }
  });

  it("reads the working directory when it names no path", () => {
    expect(run("ls", [])).toBe(true);
    expect(run("ls", [], false)).toBe(false);
    expect(run("rg", ["p"], false)).toBe(false);
    expect(run("grep", ["-r", "p"], false)).toBe(false);
    expect(run("grep", ["p"], false)).toBe(true);
    expect(run("cat", ["-"], false)).toBe(true);
    expect(run("wc", ["-l"], false)).toBe(true);
  });

  it("reads every word after -- as a path", () => {
    expect(run("cat", ["--", "-n"])).toBe(false);
    expect(run("cat", ["--", "/ok/-n"])).toBe(true);
  });
});
