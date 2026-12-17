import { describe, expect, it } from "vite-plus/test";

import { cdBeforeGitDenialReason, findCdBeforeGit } from "./claudeCdGitGuard.ts";

describe("findCdBeforeGit", () => {
  it.each([
    ["cd /work/repo && git status", "/work/repo"],
    ["cd /work/repo; git status", "/work/repo"],
    ["cd /work/repo && git add -A && git commit -m x && git push", "/work/repo"],
    ["cd /work/repo && npm ci && git status", "/work/repo"],
    ["cd /work/repo\ngit status", "/work/repo"],
    ['cd "/work/my repo" && git status', "/work/my repo"],
    ["cd '/work/my repo' && git status", "/work/my repo"],
    ["cd -- /work/repo && git log", "/work/repo"],
    ["(cd /work/repo && git status)", "/work/repo"],
    ["echo hi; cd /work/repo || exit 1; git status", "/work/repo"],
    ["cd /work/repo && FOO=1 git status", "/work/repo"],
    ["cd /work/repo && /usr/bin/git status", "/work/repo"],
    ["cd /work/repo && git -C other status", "/work/repo"],
    ["cd /work/repo && ls | git apply -", "/work/repo"],
    ["cd /work/repo && command git status", "/work/repo"],
  ])("finds the cd before git in %j", (command, dir) => {
    expect(findCdBeforeGit(command)).toEqual({ dir });
  });

  it.each([
    "git -C /work/repo status",
    "git -C /work/repo add -A && git -C /work/repo commit -m x",
    "git status",
    "cd /work/repo && ls",
    "cd /work/repo && npm test",
    "git status && cd /work/repo",
    'git commit -m "fix: run cd /tmp && git status"',
    "git commit -m 'cd /tmp; git status'",
    'echo "cd /tmp && git status"',
    "cd /work/repo && echo git",
    "cd /work/repo && ls .git",
    "cd /work/repo && gitk",
    "cd /work/repo && cat git.txt",
    "# cd /tmp && git status",
    "",
    "cd",
  ])("leaves %j alone", (command) => {
    expect(findCdBeforeGit(command)).toBeNull();
  });

  it("names git -C <dir> and absolute paths in the denial", () => {
    const reason = cdBeforeGitDenialReason("/work/repo");
    expect(reason).toContain("git -C /work/repo");
    expect(reason).toContain("absolute path");
  });

  it("quotes a directory with spaces in the suggested command", () => {
    expect(cdBeforeGitDenialReason("/work/my repo")).toContain("git -C '/work/my repo'");
  });
});
