// oxlint-disable effecttsgo/node-builtin-import -- A real temp home and checkout, with symlinks, which the policy reads synchronously.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  contains,
  hasSecretSegment,
  logicalPath,
  makeReadPolicy,
  namesSecret,
  resolveReal,
  segmentsOf,
} from "./readRoots.ts";

const base = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "read-roots-")));
const home = NodePath.join(base, "home");
const cwd = NodePath.join(base, "checkout");
const outside = NodePath.join(base, "outside");
const folder = NodePath.join(base, "folder");

beforeAll(() => {
  for (const directory of [
    NodePath.join(cwd, "src"),
    NodePath.join(outside, "deep"),
    NodePath.join(home, ".ahrena-code", "userdata", "logs"),
    NodePath.join(home, ".ahrena-code", "userdata", "attachments"),
    NodePath.join(home, "Workspace", "proj"),
    NodePath.join(cwd, ".git"),
    NodePath.join(folder, "repoA", ".git"),
    NodePath.join(folder, "repoB"),
  ])
    NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(folder, "repoB", "prod.yml"), "x");
  NodeFS.symlinkSync(outside, NodePath.join(cwd, "link"));
  NodeFS.symlinkSync(NodePath.join(base, "missing"), NodePath.join(cwd, "dangling"));
  NodeFS.symlinkSync(NodePath.join(cwd, "src"), NodePath.join(cwd, "inside"));
});

afterAll(() => {
  NodeFS.rmSync(base, { recursive: true, force: true });
});

describe("makeReadPolicy", () => {
  it("#698/AC-2 denies checkout and drive reads with an unresolved Claude home", () => {
    const denied = makeReadPolicy({ cwd, home, claudeConfigDirs: null });
    expect(denied.readsCwd).toBe(false);
    expect(denied.canRead("src")).toBe(false);
    expect(denied.canRead("D:/checkout/src")).toBe(false);
  });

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

describe("#698/AC-2 Windows read roots", () => {
  const win = NodePath.win32;
  const checkout = "D:\\repo";
  const share = "\\\\server\\share\\repo";
  const privateRoot = win.resolve(checkout, "private", "projects");

  it("keeps drive and UNC paths absolute and identifies private descendants and ancestors", () => {
    expect(logicalPath("D:/repo/src", "C:\\home", checkout, win)).toBe("D:/repo/src");
    expect(logicalPath(share, "C:\\home", checkout, win)).toBe(share);
    expect(logicalPath("\\repo\\src", "C:\\home", checkout, win)).toBe("D:\\repo\\src");
    expect(contains(share, "//SERVER/share/REPO/projects", win)).toBe(true);
    expect(contains(share, "\\\\server\\other\\repo", win)).toBe(false);
    expect(contains(privateRoot, "d:/REPO/private/PROJECTS/file", win)).toBe(true);
    expect(contains("D:/repo/private", privateRoot, win)).toBe(true);
    expect(contains(privateRoot, "D:\\repo\\private\\projects-public", win)).toBe(false);
    expect(contains(checkout, "C:\\repo\\src", win)).toBe(false);
    expect(contains(checkout, "D:\\repo\\src", win)).toBe(true);
    expect(hasSecretSegment(segmentsOf("src\\.env", win))).toBe(true);
  });

  it("resolves missing descendants through the nearest existing UNC link", () => {
    const alias = win.join(share, "alias");
    const real = resolveReal(win.join(alias, "new", "file"), win, (prefix) =>
      prefix === alias ? privateRoot : undefined,
    );
    expect(real).toBe(win.join(privateRoot, "new", "file"));
  });
});
