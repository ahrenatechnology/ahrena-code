// oxlint-disable effecttsgo/node-builtin-import -- A real temp home and checkout, with symlinks, which the policy reads synchronously.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { makeReadPolicy, namesSecret } from "./readRoots.ts";

const base = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "read-roots-")));
const home = NodePath.join(base, "home");
const cwd = NodePath.join(base, "checkout");
const outside = NodePath.join(base, "outside");
const repo = NodePath.join(base, "repo");
const folder = NodePath.join(base, "folder");

beforeAll(() => {
  for (const directory of [
    NodePath.join(cwd, "src"),
    NodePath.join(outside, "deep"),
    NodePath.join(home, ".ahrena-code", "userdata", "logs"),
    NodePath.join(home, ".ahrena-code", "userdata", "attachments"),
    NodePath.join(home, "Workspace", "proj"),
    NodePath.join(cwd, ".git"),
    NodePath.join(repo, "tracked"),
    NodePath.join(repo, "untracked", "deep"),
    NodePath.join(repo, "clean"),
    NodePath.join(folder, "repoA", ".git"),
    NodePath.join(folder, "repoB"),
  ])
    NodeFS.mkdirSync(directory, { recursive: true });
  NodeChildProcess.execFileSync("git", ["init", "--quiet", repo], { stdio: "ignore" });
  NodeFS.writeFileSync(NodePath.join(repo, "tracked", "token.ts"), "x");
  NodeFS.writeFileSync(NodePath.join(repo, "clean", "a.ts"), "x");
  NodeFS.writeFileSync(NodePath.join(repo, "untracked", "deep", "token.txt"), "x");
  NodeFS.writeFileSync(NodePath.join(repo, "untracked", "a.ts"), "x");
  NodeFS.writeFileSync(NodePath.join(repo, ".gitignore"), "ignored.key\n");
  NodeFS.writeFileSync(NodePath.join(repo, "clean", "ignored.key"), "x");
  NodeChildProcess.execFileSync(
    "git",
    ["-C", repo, "add", "tracked/token.ts", "clean/a.ts", ".gitignore"],
    {
      stdio: "ignore",
    },
  );
  NodeFS.writeFileSync(NodePath.join(folder, "repoB", "prod.yml"), "x");
  NodeFS.symlinkSync(outside, NodePath.join(cwd, "link"));
  NodeFS.symlinkSync(NodePath.join(base, "missing"), NodePath.join(cwd, "dangling"));
  NodeFS.symlinkSync(NodePath.join(cwd, "src"), NodePath.join(cwd, "inside"));
});

afterAll(() => {
  NodeFS.rmSync(base, { recursive: true, force: true });
});

describe("makeReadPolicy", () => {
  // Built per test: the roots are resolved when the policy is made, after the fixture exists.
  const policy = { canRead: (word: string) => makeReadPolicy({ cwd, home }).canRead(word) };

  it.each([
    ".",
    "src",
    "src/new.ts",
    "inside",
    "inside/new.ts",
    "src/./../src",
    NodePath.join(cwd, "src"),
  ])("reads %j", (word) => {
    expect(policy.canRead(word)).toBe(true);
  });

  it.each([
    "",
    "~",
    "~/",
    "~/.ahrena-code/userdata",
    "~/.ahrena-code/userdata/logs",
    "~/.ahrena-code/userdata/attachments/x.png",
    "~/.ahrena-code",
    "~/Workspace",
    "~/Workspace/proj/new.txt",
    "/var/log",
    "/var/log/system.log",
    "~user/x",
    "/etc/passwd",
    "/",
    "..",
    "src/../..",
    "link",
    "link/deep",
    "link/new",
    "dangling",
    "link/../src",
    "link/..",
    "missing/../src",
    "src/.env",
    "src/.env.local",
    "src/my-credentials.json",
    "src/SECRET.txt",
    "src/api_token",
    "src/a.pem",
    "src/a.key",
    "src/a.p12",
    "src/id_rsa.pub",
    "src/id_ed25519",
    "src/.netrc",
    "src/.envrc",
    "src/terraform.tfstate",
    "src/terraform.tfstate.backup",
    "src/prod.tfvars",
    "src/prod.auto.tfvars.json",
    "src/.pgpass",
    "src/.dev.vars",
    "src/a.pfx",
    "src/a.jks",
    "src/a.keystore",
    "src/kubeconfig",
    "src/Dev-KubeConfig.yaml",
    ".aws/config",
    "x/.ssh/y",
    ".gnupg",
    "bad\0name",
  ])("refuses %j", (word) => {
    expect(policy.canRead(word)).toBe(false);
  });

  it("refuses a relative path when no checkout is known", () => {
    const noCheckout = makeReadPolicy({ home });
    expect(noCheckout.readsCwd).toBe(false);
    expect(noCheckout.canRead("src")).toBe(false);
    expect(noCheckout.canRead("~/Workspace/proj")).toBe(false);
  });

  it("uses the process home when none is given", () => {
    expect(makeReadPolicy({ cwd }).canRead("~/.aws/credentials")).toBe(false);
    expect(makeReadPolicy({ cwd }).canRead("src")).toBe(true);
  });

  it("does not treat a working directory that is not inside a git work tree as a root", () => {
    const notRepo = makeReadPolicy({ cwd: folder, home });
    expect(notRepo.readsCwd).toBe(false);
    expect(notRepo.canRead("repoB/prod.yml")).toBe(false);
    expect(notRepo.canRead("repoA")).toBe(false);
    expect(notRepo.canRead(".")).toBe(false);
  });

  it("takes the top level of the work tree as the root, from a subdirectory", () => {
    const sub = makeReadPolicy({ cwd: NodePath.join(cwd, "src"), home });
    expect(sub.readsCwd).toBe(true);
    expect(sub.canRead("..")).toBe(true);
    expect(sub.canRead("../../outside")).toBe(false);
  });

  it("does not treat a working directory that holds the home as a root", () => {
    expect(makeReadPolicy({ cwd: home, home }).readsCwd).toBe(false);
    expect(makeReadPolicy({ cwd: base, home }).readsCwd).toBe(false);
    expect(makeReadPolicy({ cwd: "relative", home }).readsCwd).toBe(false);
  });

  it.each([
    ".git",
    ".git/config",
    "./.git/config",
    "src/../.git/config",
    ".git/HEAD",
    ".git/modules",
    ".git/modules/sub",
    ".git/modules/sub/config",
    "src/../.git/modules/sub/config",
    "sub/.git",
    "sub/.GIT/modules/x/config",
  ])("refuses %j, a path with a .git segment", (word) => {
    expect(makeReadPolicy({ cwd, home }).canRead(word)).toBe(false);
  });

  it.each([
    [".", false],
    ["src", false],
    ["src/new.ts", false],
    ["~/Workspace/proj", true],
    ["~/.ahrena-code/userdata/logs", true],
  ])("reads %j as a directory outside a git repository: %j", (word, outsideGit) => {
    expect(makeReadPolicy({ cwd, home }).isDirectoryOutsideGit(word)).toBe(outsideGit);
  });
});

describe("directoryHoldsSecret", () => {
  const holds = (word: string): boolean =>
    makeReadPolicy({ cwd: repo, home }).directoryHoldsSecret(word);

  it.each([".", "untracked", "./untracked", NodePath.join(repo, "untracked")])(
    "is true for %j, which holds an untracked secret-named file",
    (word) => {
      expect(holds(word)).toBe(true);
    },
  );

  it.each(["clean", "tracked", "clean/a.ts", "untracked/a.ts"])(
    "is false for %j, which holds none, a tracked name, an ignored one or is a file",
    (word) => {
      expect(holds(word)).toBe(false);
    },
  );

  it("is true when git cannot list the directory", () => {
    expect(makeReadPolicy({ cwd, home }).directoryHoldsSecret(".")).toBe(true);
  });
});

describe("namesSecret", () => {
  it.each([
    "HEAD:.git/config",
    ".git/config",
    "a/.git",
    ".GIT/Config",
    ".git/modules/sub/config",
    "config/.git/HEAD",
    "HEAD:.git/modules/sub/config",
  ])("names %j", (text) => {
    expect(namesSecret(text)).toBe(true);
  });

  it.each(["HEAD:.gitignore", "src/.github/config", ".git-blame-ignore-revs", ".github/config"])(
    "does not name %j",
    (text) => {
      expect(namesSecret(text)).toBe(false);
    },
  );
});
