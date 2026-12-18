// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { isolatedGitEnv } from "./git-isolation.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

const repoWithSubdirectory = () => {
  const repo = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-isolation-")),
  );
  roots.push(repo);
  NodeChildProcess.execFileSync("git", ["init", "--quiet", repo]);
  const scratch = NodePath.join(repo, "scratch");
  NodeFS.mkdirSync(scratch);
  return { repo, scratch };
};

const gitDir = (cwd: string, env: Record<string, string>) =>
  NodeChildProcess.execFileSync("git", ["rev-parse", "--git-dir"], { cwd, env, stdio: "pipe" });

const plainEnv = (): Record<string, string> => ({
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
});

describe("isolatedGitEnv", () => {
  it("fences discovery so a directory inside a repository is not found as one", () => {
    const { scratch } = repoWithSubdirectory();

    expect(() => gitDir(scratch, plainEnv())).not.toThrow();
    expect(() => gitDir(scratch, isolatedGitEnv(plainEnv(), scratch))).toThrow();
  });

  it("drops variables that point git at a repository and keeps the rest", () => {
    const { repo, scratch } = repoWithSubdirectory();
    const env = isolatedGitEnv(
      {
        ...plainEnv(),
        GIT_DIR: NodePath.join(repo, ".git"),
        GIT_WORK_TREE: repo,
        GIT_INDEX_FILE: NodePath.join(repo, ".git", "index"),
        GIT_COMMON_DIR: NodePath.join(repo, ".git"),
        GIT_OBJECT_DIRECTORY: NodePath.join(repo, ".git", "objects"),
        CLAUDE_CONFIG_DIR: "/config",
      },
      scratch,
    );

    expect(Object.keys(env).filter((name) => name.startsWith("GIT_"))).toEqual([
      "GIT_CEILING_DIRECTORIES",
    ]);
    expect(env.GIT_CEILING_DIRECTORIES).toBe(NodePath.dirname(scratch));
    expect(env.CLAUDE_CONFIG_DIR).toBe("/config");
    expect(() => gitDir(scratch, env)).toThrow();
  });
});
