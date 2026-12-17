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

  it.each([
    ["cd /a && cd /b && git status", "/b"],
    ["cd /a; cd /b; git status", "/b"],
    ["cd rel && git status", "rel"],
    ["cd /a && cd rel && git status", null],
    ["cd /a && cd .. && git status", null],
    ['cd /a && cd "$X" && git status', null],
    ["cd - && git status", null],
    ["cd /a && git status && cd /b && git log", "/a"],
    ["cd /a && cd && git status", null],
    ["cd /a && cd -- && git status", null],
    ["cd /a && cd ~ && git status", null],
    ["cd /a && cd ~/work && git status", null],
    ["cd /a && cd -P && git status", null],
    ["cd && git status", "~"],
  ])("names the directory git runs in for %j", (command, dir) => {
    expect(findCdBeforeGit(command)).toEqual({ dir });
  });

  it.each([
    "cat > s.sh <<'EOF'\ncd /repo\ngit pull\nEOF",
    'cat > s.sh <<"EOF"\ncd /repo\ngit pull\nEOF',
    "cat > s.sh <<EOF\ncd /repo\ngit pull\nEOF",
    "cat > s.sh <<-EOF\n\tcd /repo\n\tgit pull\n\tEOF",
    "cat <<A > a.sh <<B\ncd /r\nA\ngit pull\nB",
    "cat <<'EOF' | sh\ncd /repo\ngit pull\nEOF\nls",
    "cd /r && cat <<EOF # note\ngit pull\nEOF",
    "cd /r && cat <<'EOF' | sh # note\ngit pull\nEOF",
    "cat <<EOF # note\ncd /repo\ngit pull\nEOF",
    "cat <<'EOF' # note\ncd /repo\ngit pull\nEOF\nls",
    "cat <<-EOF  # note\n\tcd /repo\n\tgit pull\n\tEOF",
  ])("does not read a heredoc body as commands in %j", (command) => {
    expect(findCdBeforeGit(command)).toBeNull();
  });

  it("still reads commands around a heredoc", () => {
    expect(findCdBeforeGit("cd /r && cat <<EOF\nx\nEOF\ngit status")).toEqual({ dir: "/r" });
    expect(findCdBeforeGit("cat <<EOF\nx\nEOF\ncd /r && git status")).toEqual({ dir: "/r" });
  });

  it.each([
    ["echo $((1<<2)) && cd /r && git status", "/r"],
    ["echo $(( (1<<2) + 1 )) && cd /r && git status", "/r"],
    ["x=$[1<<2]; cd /r && git status", "/r"],
    ["((x = 1<<2)); cd /r && git status", "/r"],
    ["echo $((1<<2))\ncd /r && git status", "/r"],
    ["cd /r # note\ngit status", "/r"],
    ["((cd /r && git status) )", "/r"],
    ["((cd /r; git status); ls)", "/r"],
    ["for i in 1 2; do ((n = n<<1)); done\ncd /r && git status", "/r"],
    ["if true; then ((n = n<<1)); else ((n = n<<2)); fi\ncd /r && git status", "/r"],
    ["while ((n<<1)); do ls; done\ncd /r && git status", "/r"],
    ["! ((n = n<<1))\ncd /r && git status", "/r"],
    ["{ ((n = n<<1)); }\ncd /r && git status", "/r"],
    ["time ((n = n<<1))\ncd /r && git status", "/r"],
  ])("does not read << in arithmetic or a comment as a heredoc in %j", (command, dir) => {
    expect(findCdBeforeGit(command)).toEqual({ dir });
  });

  it("falls back to a generic git -C <dir> when the directory is unknown", () => {
    expect(cdBeforeGitDenialReason(null)).toContain("git -C <dir>");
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
