import { describe, expect, it } from "vite-plus/test";

import { namesProtectedPath } from "./protectedPaths.ts";

const options = { cwd: "/w/repo", home: "/Users/x" };

describe("namesProtectedPath", () => {
  it.each([
    ".git/hooks/pre-push",
    "/w/repo/.GIT/config",
    ".claude/settings.local.json",
    ".claude/hooks/a.py",
    "sub/.mcp.json",
    "~/.ssh/authorized_keys",
    "$HOME/.zshrc",
    "${HOME}/.config/git/config",
    "/Users/x/.gitconfig",
    "/Users/x/Library/LaunchAgents/a.plist",
    "/Library/LaunchDaemons/a.plist",
    "src/../.git/config",
  ])("protects %j", (path) => {
    expect(namesProtectedPath(path, options)).toBe(true);
  });

  it.each([
    "src/a.ts",
    ".github/workflows/ci.yml",
    ".gitignore",
    ".gitattributes",
    ".claude/skills/a.md",
    ".claude/worktrees/x/src/a.ts",
    "dotfiles/.zshrc",
    "/Users/x/notes/settings.json",
  ])("leaves %j", (path) => {
    expect(namesProtectedPath(path, options)).toBe(false);
  });
});
