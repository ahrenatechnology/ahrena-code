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
    "~/.config/systemd/user",
    "~/.config/autostart",
    "~/.config/autostart/a.desktop",
    "~/.config/environment.d/a.conf",
    "~/.local/share/systemd/user/a.service",
    "/Applications/Ahrena Code.app",
    "/Applications/Ahrena Code.app/Contents/Resources/app.asar",
    "~/Applications/Ahrena Code (Beta).app/Contents/MacOS/Ahrena Code",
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
    "~/.config/systemd/user-preset",
    "~/.config/autostart.bak/a",
    "release/mac-arm64/Ahrena Code.app/Contents/Resources/app.asar",
    "/Applications/Other.app/Contents/Info.plist",
  ])("leaves %j", (path) => {
    expect(namesProtectedPath(path, options)).toBe(false);
  });
});
