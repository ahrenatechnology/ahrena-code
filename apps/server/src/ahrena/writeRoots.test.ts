// oxlint-disable effecttsgo/node-builtin-import -- A real temp home, scratchpad and checkout, with symlinks, which the policy reads synchronously.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { judgeExport, makeWritePolicy, pathExists, scratchChildOf } from "./writeRoots.ts";

const base = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "write-roots-")),
);
const home = NodePath.join(base, "home");
const checkout = NodePath.join(base, "checkout");
const attachments = NodePath.join(base, "attachments");
const tmp = NodePath.join(base, "tmp");
// Stands for /tmp, which on macOS is a link to /private/tmp, the folder that holds the provider scratchpad.
const tmpReal = NodePath.join(base, "private-tmp");
const tmpLink = NodePath.join(base, "tmp-link");
const secretCwd = NodePath.join(base, "secret-area", "work");
const awsAttachments = NodePath.join(home, ".aws", "attachments");
const outside = NodePath.join(base, "outside");
const stateScratch = NodePath.join(base, "state", "scratch");
// The working directory of a plain chat: a direct child of the session scratch folder.
const scratch = NodePath.join(stateScratch, "2026-12-15-make-a-list-9f9f");
const tokenScratch = NodePath.join(stateScratch, "2026-12-15-token-usage-report-1a2b");
const tokenElsewhere = NodePath.join(base, "elsewhere", "token-x");
const nestedCheckout = NodePath.join(home, "x", ".claude", "worktrees", "y");
const tokenTmp = NodePath.join(base, "token-tmp");

beforeAll(() => {
  for (const directory of [
    NodePath.join(home, "Downloads"),
    NodePath.join(home, "Desktop"),
    NodePath.join(home, "Documents", "reports"),
    NodePath.join(home, ".aws"),
    NodePath.join(scratch, "sub"),
    NodePath.join(checkout, ".git"),
    NodePath.join(checkout, "src"),
    attachments,
    awsAttachments,
    tmp,
    NodePath.join(tmpReal, "claude-1", "scratchpad"),
    secretCwd,
    outside,
    NodePath.join(nestedCheckout, ".git"),
    NodePath.join(home, ".claude", "hooks"),
    NodePath.join(home, ".codex"),
    tokenScratch,
    tokenElsewhere,
    tokenTmp,
  ])
    NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.symlinkSync(checkout, NodePath.join(scratch, "to-checkout"));
  NodeFS.symlinkSync(outside, NodePath.join(scratch, "to-outside"));
  NodeFS.symlinkSync(checkout, NodePath.join(home, "Downloads", "to-checkout"));
  NodeFS.symlinkSync(NodePath.join(home, ".aws"), NodePath.join(home, "Documents", "to-aws"));
  NodeFS.symlinkSync(NodePath.join(base, "missing"), NodePath.join(home, "Downloads", "dangling"));
  NodeFS.symlinkSync(NodePath.join(home, "Downloads"), NodePath.join(scratch, "to-downloads"));
  NodeFS.symlinkSync(tmpReal, tmpLink);
});

afterAll(() => {
  NodeFS.rmSync(base, { recursive: true, force: true });
});

// Built per test: the roots are resolved when the policy is made, after the fixture exists.
const canWrite = (word: string, cwd: string | null = scratch) =>
  makeWritePolicy({
    cwd,
    home,
    scratchRoot: stateScratch,
    attachmentsDir: attachments,
    tmpDirs: [tmp, tmpLink],
  }).canWrite(word);

describe("makeWritePolicy", () => {
  it.each([
    NodePath.join(scratch, "report.md"),
    NodePath.join(scratch, "report.html"),
    "report.html",
    "sub/report.md",
    NodePath.join(scratch, "new", "deeper", "report.md"),
    "~/Downloads/report.md",
    NodePath.join(home, "Desktop", "report.svg"),
    NodePath.join(home, "Documents", "reports", "q4.html"),
    NodePath.join(attachments, "report.md"),
    NodePath.join(tmp, "report.md"),
    NodePath.join(scratch, "to-downloads", "report.md"),
  ])("#494/AC-1 writes %j", (word) => {
    expect(canWrite(word)).toBe(true);
  });

  it.each([
    NodePath.join(checkout, "report.md"),
    NodePath.join(checkout, "src", "a.ts"),
    NodePath.join(scratch, "to-checkout", "report.md"),
    NodePath.join(home, "Downloads", "to-checkout", "report.md"),
  ])("#494/AC-2 refuses %j inside a git work tree", (word) => {
    expect(canWrite(word)).toBe(false);
  });

  it("#494/AC-2 gives a checkout working directory no write root, relative or absolute", () => {
    expect(canWrite("report.html", checkout)).toBe(false);
    expect(canWrite(NodePath.join(checkout, "src", "report.html"), checkout)).toBe(false);
    expect(canWrite("~/Downloads/report.md", checkout)).toBe(true);
  });

  it.each([
    "~/.aws/credentials",
    NodePath.join(home, ".aws", "config"),
    NodePath.join(home, "Downloads", ".ssh", "id_ed25519"),
    NodePath.join(home, "Downloads", ".env"),
    NodePath.join(home, "Documents", "to-aws", "credentials"),
    NodePath.join(scratch, "api-token.pdf"),
    NodePath.join(scratch, "sub", ".git", "hooks", "pre-commit"),
    NodePath.join(scratch, "sub", ".GIT", "config"),
  ])("#494/AC-3 refuses %j under a secret name or a .git segment", (word) => {
    expect(canWrite(word)).toBe(false);
  });

  it.each([
    [".claude", NodePath.join(home, ".claude")],
    [".codex", NodePath.join(home, ".codex")],
  ])("#494/AC-3 refuses every file when the working directory is %s", (_name, cwd) => {
    expect(canWrite(NodePath.join(cwd, "settings.json"), cwd)).toBe(false);
    expect(canWrite(NodePath.join(cwd, "hooks", "x.sh"), cwd)).toBe(false);
    expect(canWrite("report.md", cwd)).toBe(false);
  });

  it.each([
    NodePath.join(scratch, "to-outside", "report.md"),
    NodePath.join(outside, "report.md"),
    NodePath.join(home, "report.md"),
    NodePath.join(home, "Downloads", "dangling"),
    NodePath.join(home, "Downloads", "dangling", "report.md"),
    "/etc/hosts",
    "../outside/report.md",
    "sub/../../outside/report.md",
    "~other/report.md",
    "",
  ])("#494/AC-3 refuses %j outside the roots or unresolvable", (word) => {
    expect(canWrite(word)).toBe(false);
  });

  it.each([
    NodePath.join(tmp, "report.md"),
    NodePath.join(tmpLink, "report.md"),
    NodePath.join(tmpReal, "claude-1", "scratchpad", "report.md"),
  ])("#494/AC-1 writes %j in a temporary directory, by its real path", (word) => {
    expect(canWrite(word)).toBe(true);
  });

  it("#494/AC-3 drops a temporary directory that holds the home, or whose own path names a secret", () => {
    const holdsHome = makeWritePolicy({ cwd: null, home, tmpDirs: [base] });
    expect(holdsHome.canWrite(NodePath.join(base, "outside", "report.md"))).toBe(false);
    expect(holdsHome.canWrite(NodePath.join(home, "report.md"))).toBe(false);
    const secret = makeWritePolicy({ cwd: null, home, tmpDirs: [tokenTmp] });
    expect(secret.canWrite(NodePath.join(tokenTmp, "report.md"))).toBe(false);
  });

  it("#494/AC-1 takes only the process temporary directory when no list is given, not /tmp", () => {
    vi.stubEnv("TMPDIR", tmp);
    try {
      const policy = makeWritePolicy({ cwd: null, home });
      expect(policy.canWrite(NodePath.join(tmp, "report.md"))).toBe(true);
      expect(policy.canWrite("/tmp/write-roots-probe.md")).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("#494/AC-1 skips a temporary directory that does not exist", () => {
    const policy = makeWritePolicy({ cwd: null, home, tmpDirs: [NodePath.join(base, "no-tmp")] });
    expect(policy.canWrite(NodePath.join(base, "no-tmp", "report.md"))).toBe(false);
  });

  // Agent configuration: a write there changes what a later session runs, wherever the root is.
  const AGENT_CONFIG = [
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".mcp.json",
    "CLAUDE.md",
    "AGENTS.md",
    "agents.md",
    ".codex/config.toml",
    ".github/workflows/ci.yml",
    ".github/actions/setup/action.yml",
    "sub/.claude/hooks/run.sh",
    "sub/../.claude/x.json",
  ] as const;

  it.each(AGENT_CONFIG)("#494/AC-3 refuses %j below every root", (relative) => {
    for (const root of [scratch, NodePath.join(home, "Downloads"), attachments, tmp, tmpLink])
      expect(canWrite(NodePath.join(root, relative)), root).toBe(false);
    expect(canWrite(relative)).toBe(false);
  });

  it("#494/AC-3 refuses agent configuration through a link to a root", () => {
    expect(canWrite(NodePath.join(scratch, "to-downloads", ".claude", "settings.json"))).toBe(
      false,
    );
  });

  // Provider workspace configuration the named lists do not know: every hidden segment below a root is
  // refused, so a provider that adds a new dot-folder is covered before the list is.
  const HIDDEN = [
    ".kiro/settings/mcp.json",
    ".kiro/steering/rules.md",
    ".pi/settings.json",
    ".agent/rules/rules.md",
    ".github/copilot-instructions.md",
    ".github/notes.md",
    ".brand-new-agent/config.json",
    "sub/.hidden/notes.md",
    "sub/../.pi/settings.json",
  ] as const;

  it.each(HIDDEN)("#494/AC-3 refuses %j below the scratch folder and ~/Documents", (relative) => {
    for (const root of [scratch, NodePath.join(home, "Documents")])
      expect(canWrite(NodePath.join(root, relative)), root).toBe(false);
    expect(canWrite(relative)).toBe(false);
  });

  it("#494/AC-3 refuses a hidden folder reached through a link to a root", () => {
    expect(canWrite(NodePath.join(scratch, "to-downloads", ".kiro", "settings", "mcp.json"))).toBe(
      false,
    );
  });

  it("#494/AC-3 refuses every path when the working directory itself carries a secret name", () => {
    for (const cwd of [
      NodePath.join(home, ".aws"),
      NodePath.join(home, "Documents", "to-aws"),
      secretCwd,
    ]) {
      expect(canWrite("config", cwd), cwd).toBe(false);
      expect(canWrite(NodePath.join(cwd, "config"), cwd), cwd).toBe(false);
    }
    expect(canWrite("~/.aws/config", NodePath.join(home, ".aws"))).toBe(false);
    expect(canWrite("~/Downloads/report.md", NodePath.join(home, ".aws"))).toBe(true);
  });

  it("#494/AC-3 refuses the attachments directory when its own path carries a secret name", () => {
    const policy = makeWritePolicy({
      cwd: null,
      home,
      attachmentsDir: awsAttachments,
      tmpDirs: [],
    });
    expect(policy.canWrite(NodePath.join(awsAttachments, "report.md"))).toBe(false);
  });

  it("refuses a relative path when the working directory is unknown or holds the home", () => {
    expect(canWrite("report.html", null)).toBe(false);
    expect(canWrite("~/Downloads/report.md", null)).toBe(true);
    expect(canWrite("report.html", home)).toBe(false);
    expect(canWrite(NodePath.join(home, "elsewhere", "report.html"), home)).toBe(false);
    expect(canWrite("report.html", "/")).toBe(false);
  });
});

describe("makeWritePolicy, the session scratch folder", () => {
  const policy = (cwd: string) =>
    makeWritePolicy({
      cwd,
      home,
      scratchRoot: stateScratch,
      attachmentsDir: attachments,
      tmpDirs: [tmp],
    });

  it("#494/AC-1 keeps a scratch folder whose slug names a token as a write root", () => {
    expect(policy(tokenScratch).canWrite(NodePath.join(tokenScratch, "report.html"))).toBe(true);
    expect(policy(tokenScratch).canWrite("report.html")).toBe(true);
  });

  it.each(["token.txt", ".env", "sub/credentials.json", ".git/config", ".claude/settings.json"])(
    "#494/AC-3 still refuses %s below that scratch folder",
    (name) => {
      expect(policy(tokenScratch).canWrite(NodePath.join(tokenScratch, name))).toBe(false);
    },
  );

  it("#494/AC-3 still refuses a working directory named token-x when it is not a scratch folder", () => {
    expect(policy(tokenElsewhere).canWrite(NodePath.join(tokenElsewhere, "report.html"))).toBe(
      false,
    );
    expect(policy(tokenElsewhere).canWrite("report.html")).toBe(false);
  });

  it("#494/AC-3 refuses a token-named folder below the scratch root's direct child, and without a scratch root", () => {
    const deeper = NodePath.join(tokenScratch, "sub");
    NodeFS.mkdirSync(deeper, { recursive: true });
    expect(policy(deeper).canWrite(NodePath.join(deeper, "a.html"))).toBe(false);
    const nested = NodePath.join(stateScratch, "plain", "token-x");
    NodeFS.mkdirSync(nested, { recursive: true });
    expect(policy(nested).canWrite(NodePath.join(nested, "a.html"))).toBe(false);
    expect(
      makeWritePolicy({ cwd: tokenScratch, home, tmpDirs: [tmp] }).canWrite(
        NodePath.join(tokenScratch, "report.html"),
      ),
    ).toBe(false);
  });
});

describe("makeWritePolicy, the working directory and the file formats", () => {
  const plain = NodePath.join(base, "plain-cwd");
  const policy = (cwd: string) =>
    makeWritePolicy({
      cwd,
      home,
      scratchRoot: stateScratch,
      attachmentsDir: attachments,
      tmpDirs: [tmp],
    });

  beforeAll(() => {
    NodeFS.mkdirSync(plain, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "Desktop"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "Documents", "LaunchAgents"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, ".config"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "Library", "LaunchAgents"), { recursive: true });
  });

  it("#494/AC-3 gives a non-repository folder that is not the session scratch folder no write root", () => {
    for (const cwd of [plain, NodePath.join(home, ".config"), NodePath.join(home, "Library")]) {
      expect(policy(cwd).canWrite("report.html"), cwd).toBe(false);
      expect(policy(cwd).canWrite(NodePath.join(cwd, "report.html")), cwd).toBe(false);
      expect(policy(cwd).canWrite(NodePath.join(cwd, "sub", "report.md")), cwd).toBe(false);
    }
  });

  it("#494/AC-1 still gives the scratch folder's child a write root for an allowed extension", () => {
    expect(policy(scratch).canWrite("report.html")).toBe(true);
    expect(policy(scratch).canWrite(NodePath.join(scratch, "data.csv"))).toBe(true);
  });

  it("#494/AC-3 still writes the other roots when the working directory is no write root", () => {
    expect(policy(plain).canWrite("~/Downloads/report.html")).toBe(true);
    expect(policy(plain).canWrite(NodePath.join(attachments, "report.md"))).toBe(true);
  });

  it.each([
    "~/Desktop/x.terminal",
    "~/Documents/LaunchAgents/x.plist",
    NodePath.join(home, "Library", "LaunchAgents", "x.plist"),
    NodePath.join(home, ".config", "x.plist"),
    "~/Downloads/script.sh",
    "~/Downloads/Makefile",
    "~/Downloads/report",
    "~/Downloads/.profile",
    "~/Downloads/.html",
    "~/Downloads/report.html.sh",
    "~/Downloads/report.pdf",
    "~/Downloads/report.png",
    "~/Downloads/report.docx",
    "~/Downloads/report.html.",
    "~/Downloads/package.json",
    "~/Downloads/.mcp.json",
  ])("#494/AC-3 refuses %s, which is not a text format", (word) => {
    expect(policy(scratch).canWrite(word)).toBe(false);
    expect(policy(scratch).realPath(word)).toBeNull();
  });

  it.each([
    "CLAUDE.local.md",
    "claude.LOCAL.md",
    "AGENTS.override.md",
    "opencode.json",
    "OpenCode.jsonc",
    ".opencode/agents/helper.md",
    ".opencode/opencode.json",
  ])("#494/AC-3 refuses %s, which a provider loads from a folder a session starts in", (name) => {
    for (const word of [NodePath.join(scratch, name), `~/Downloads/${name}`]) {
      expect(policy(scratch).canWrite(word), word).toBe(false);
      expect(policy(scratch).realPath(word), word).toBeNull();
    }
  });

  it.each([
    "NOTES.MD",
    "report.TXT",
    "data.Csv",
    "data.tsv",
    "config.json",
    "page.html",
    "page.htm",
    "drawing.svg",
    "notes.md",
    "plain.txt",
    "archive.2026.md",
  ])("#494/AC-1 accepts %s, an allowed extension in any case", (name) => {
    expect(policy(scratch).canWrite(NodePath.join(scratch, name))).toBe(true);
    expect(policy(scratch).canWrite(`~/Downloads/${name}`)).toBe(true);
  });
});

describe("pathExists", () => {
  it("#494/AC-4 is false for a missing file and true for a file or a dangling link", () => {
    expect(pathExists(NodePath.join(home, "Downloads", "nothing-here.pdf"))).toBe(false);
    expect(pathExists(NodePath.join(home, "Downloads", "dangling"))).toBe(true);
    expect(pathExists(NodePath.join(checkout, "src"))).toBe(true);
  });

  it("#494/AC-4 refuses, by answering true, when the path cannot be examined", () => {
    const locked = NodePath.join(base, "locked");
    NodeFS.mkdirSync(locked, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(locked, "taken.pdf"), "before");
    NodeFS.chmodSync(locked, 0o000);
    try {
      // The folder cannot be searched, so whether the file is there is unknown: it is not "missing".
      expect(pathExists(NodePath.join(locked, "taken.pdf"))).toBe(true);
      expect(pathExists(NodePath.join(locked, "other.pdf"))).toBe(true);
    } finally {
      NodeFS.chmodSync(locked, 0o700);
    }
  });
});

describe("makeWritePolicy, an export's output", () => {
  const exportPath = (word: string, format: "pdf" | "png", cwd: string | null = scratch) =>
    makeWritePolicy({
      cwd,
      home,
      scratchRoot: stateScratch,
      attachmentsDir: attachments,
      tmpDirs: [tmp],
    }).exportPath(word, format);

  it.each([
    ["report.pdf", "pdf"],
    [NodePath.join(scratch, "sub", "report.PDF"), "pdf"],
    ["~/Downloads/chart.png", "png"],
    [NodePath.join(home, "Documents", "reports", "chart.png"), "png"],
    [NodePath.join(attachments, "report.pdf"), "pdf"],
    [NodePath.join(tmp, "report.pdf"), "pdf"],
  ] as const)("#501/AC-2 creates %j as a %s in a write root", (word, format) => {
    expect(exportPath(word, format)).not.toBeNull();
  });

  it.each([
    [NodePath.join(checkout, "report.pdf"), "pdf"],
    [NodePath.join(home, "Downloads", "to-checkout", "chart.png"), "png"],
    [NodePath.join(scratch, "api-token.pdf"), "pdf"],
    [NodePath.join(home, "Downloads", ".env.pdf"), "pdf"],
    [NodePath.join(home, "Documents", "to-aws", "report.pdf"), "pdf"],
    [NodePath.join(home, ".claude", "report.pdf"), "pdf"],
    [NodePath.join(outside, "report.pdf"), "pdf"],
    [NodePath.join(home, "report.png"), "png"],
    ["/etc/report.pdf", "pdf"],
    ["", "pdf"],
  ] as const)("#501/AC-3 refuses %j as a %s", (word, format) => {
    expect(exportPath(word, format)).toBeNull();
  });

  it("#501/AC-3 takes only the extension of the format asked, and never makes an export of a text format", () => {
    expect(exportPath("report.png", "pdf")).toBeNull();
    expect(exportPath("report.pdf", "png")).toBeNull();
    expect(exportPath("report.html", "pdf")).toBeNull();
    expect(exportPath("report.pdf", "pdf")).not.toBeNull();
  });

  it("#501/AC-3 does not widen what a write may create: a PDF or PNG is no text file", () => {
    expect(canWrite("report.pdf")).toBe(false);
    expect(canWrite("chart.png")).toBe(false);
  });
});

describe("judgeExport, the one judgement of an export's two paths", () => {
  const policyFor = (cwd: string | null) => () =>
    makeWritePolicy({
      cwd,
      home,
      scratchRoot: stateScratch,
      attachmentsDir: attachments,
      tmpDirs: [tmp],
    });
  const judge = (page: string | undefined, output: string, format: "pdf" | "png" = "pdf") =>
    judgeExport({ page, output, format }, policyFor(scratch), home);

  it("#501/AC-2 allows absolute paths in a write root and returns the real paths to use", () => {
    const page = NodePath.join(scratch, "a.html");
    NodeFS.writeFileSync(page, "<p>a</p>");
    expect(judge(page, NodePath.join(scratch, "a.pdf"))).toEqual({
      outcome: "allowed",
      page,
      output: NodePath.join(scratch, "a.pdf"),
    });
    expect(judge(undefined, NodePath.join(attachments, "b.png"), "png")).toMatchObject({
      outcome: "allowed",
      page: undefined,
    });
  });

  it("#501/AC-2 expands ~/ in both paths the way a write does, so the guard and the server agree", () => {
    const page = NodePath.join(home, "Documents", "reports", "r.html");
    NodeFS.writeFileSync(page, "<p>r</p>");
    expect(judge("~/Documents/reports/r.html", "~/Downloads/r.pdf")).toEqual({
      outcome: "allowed",
      page,
      output: NodePath.join(home, "Downloads", "r.pdf"),
    });
  });

  it.each([
    ["a relative page", "a.html", NodePath.join(scratch, "o.pdf"), "page"],
    ["a relative output", NodePath.join(scratch, "a.html"), "o.pdf", "output"],
    ["a dot-relative output", NodePath.join(scratch, "a.html"), "./o.pdf", "output"],
    ["another account's home", NodePath.join(scratch, "a.html"), "~root/o.pdf", "output"],
    ["a file URL", "file:///etc/hosts.html", NodePath.join(scratch, "o.pdf"), "page"],
    ["an empty output", NodePath.join(scratch, "a.html"), "", "output"],
  ] as const)(
    "#501/AC-3 names %s as not absolute, so no policy is asked",
    (_case, page, output, role) => {
      const outcome = judge(page, output);
      expect(outcome).toMatchObject({ outcome: "not-absolute", role });
    },
  );

  it("#501/AC-3 refuses a place no export may read from or write to, naming which path", () => {
    NodeFS.writeFileSync(NodePath.join(scratch, "ok.html"), "<p>ok</p>");
    const okPage = NodePath.join(scratch, "ok.html");
    expect(judge(NodePath.join(checkout, "a.html"), NodePath.join(scratch, "o.pdf"))).toMatchObject(
      { outcome: "refused", role: "page" },
    );
    expect(judge(okPage, NodePath.join(checkout, "o.pdf"))).toMatchObject({
      outcome: "refused",
      role: "output",
    });
    expect(judge(okPage, "~/.ssh/o.pdf")).toMatchObject({ outcome: "refused", role: "output" });
    expect(judge(okPage, NodePath.join(scratch, "o.png"))).toMatchObject({
      outcome: "refused",
      role: "output",
    });
  });
});

describe("scratchChildOf", () => {
  it("names the scratch folder's child that holds a path, and nothing else", () => {
    expect(scratchChildOf(NodePath.join(scratch, "sub", "page.html"), stateScratch)).toBe(scratch);
    expect(scratchChildOf(NodePath.join(stateScratch, "page.html"), stateScratch)).toBeNull();
    expect(scratchChildOf(NodePath.join(outside, "page.html"), stateScratch)).toBeNull();
    expect(scratchChildOf("page.html", stateScratch)).toBeNull();
    expect(scratchChildOf(NodePath.join(scratch, "page.html"), undefined)).toBeNull();
  });
});
