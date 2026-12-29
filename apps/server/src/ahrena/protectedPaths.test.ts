import { describe, expect, it } from "vite-plus/test";

import { namesDeniedPath, namesProtectedPath } from "./protectedPaths.ts";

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
    "~/.t3/userdata/state.sqlite",
    "/Users/x/.ahrena-code/userdata/statev2.sqlite",
    "~/.ahrena-code/userdata",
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
    "~/.ahrena-code/worktrees/repo/src/a.ts",
    "~/.ahrena-code/dev/state.sqlite",
    "/w/repo/userdata/state.sqlite",
  ])("leaves %j", (path) => {
    expect(namesProtectedPath(path, options)).toBe(false);
  });
});

describe("namesDeniedPath", () => {
  it.each([
    "/Applications/Ahrena Code.app/Contents/Resources/app.asar",
    "~/Applications/Ahrena Code.app",
    "~/.ssh/authorized_keys",
    "~/.zshrc",
    "~/.t3/userdata/state.sqlite",
    "~/.ahrena-code/userdata/statev2.sqlite",
    "~/Library/LaunchAgents/a.plist",
    "~/.config/systemd/user/a.service",
    "~/.claude/settings.json",
    "~/.claude/hooks/a.py",
  ])("denies %j", (path) => {
    expect(namesDeniedPath(path, options)).toBe(true);
  });

  // The project's own files and Claude's project memory are routine work: they only ask.
  it.each([
    ".git/hooks/pre-push",
    ".claude/settings.local.json",
    "sub/.mcp.json",
    "~/.claude/projects/-w-repo/memory/MEMORY.md",
    "src/a.ts",
  ])("only asks for %j", (path) => {
    expect(namesDeniedPath(path, options)).toBe(false);
  });
});
