import { describe, expect, it } from "vite-plus/test";

import { findPushGateSkip, pushGateSkipReason } from "./agentPushSkip.ts";

describe("#835/AC-4 command lines that would skip the push gate", () => {
  it.each([
    "git push --no-verify",
    "git push origin HEAD --no-verif",
    "git -C /repo push --no-verify origin main",
    "/usr/bin/git -c core.hooksPath=/dev/null push",
    "git -c Core.HooksPath=/tmp/none push origin x",
    "git -c include.path=/tmp/cfg push",
    "git --config-env=core.hooksPath=NOWHERE push",
    "git --config-env core.hooksPath=NOWHERE push",
    "GIT_CONFIG_COUNT=0 git push",
    "GIT_CONFIG_PARAMETERS=\"'core.hooksPath=/dev/null'\" git push",
    "env -u GIT_CONFIG_COUNT git push",
    "env -i git push",
    "unset GIT_CONFIG_COUNT && git push",
    "export GIT_CONFIG_VALUE_0=/dev/null; git push",
    "AHRENA_PUSH_GATE_REPO=x git push",
    "vp test && timeout 60 git push --no-verify",
    'bash -lc "git push --no-verify"',
    "eval 'git push --no-verify'",
    "echo $(git push --no-verify)",
    "echo `git push --no-verify`",
    "git send-pack ../remote.git main",
    "git config alias.p 'push --no-verify' && git p",
    "git -c alias.p='push --no-verify' p",
    "git -c alias.p=push p --no-verify",
    "git config alias.p push && git p --no-verify",
  ])("refuses %s", (command) => {
    expect(findPushGateSkip(command)).not.toBeNull();
  });

  it.each([
    "git push",
    "git push -n origin main",
    "git push --no-verbose",
    "git push -u origin feat/x && echo done",
    "git -c core.hooksPath=/dev/null status",
    'git commit -m "never use git push --no-verify"',
    "git commit --no-verify -m wip && git push",
    "echo git push --no-verify",
    "cat <<'EOF'\ngit push --no-verify\nEOF",
    "git config core.hooksPath /dev/null && git push",
    "GIT_CONFIG_COUNT=0 git log",
  ])("leaves %s to the hook", (command) => {
    expect(findPushGateSkip(command)).toBeNull();
  });

  it("names the check and the command to run", () => {
    const reason = pushGateSkipReason("`--no-verify`", "vp run check:changed");
    expect(reason).toContain("`--no-verify`");
    expect(reason).toContain("Run `vp run check:changed`");
  });
});
