import { assert, describe, it } from "@effect/vitest";

import { CLAUDE_SUPERVISED_AHRENA_MCP_ALLOWED_TOOLS } from "./ClaudeAdapter.ts";
import {
  findGhApiUse,
  type GhCommandContext,
  ghApiGuardRules,
  GH_TOOL_ROWS,
} from "./claudeGhApiGuard.ts";

const context: GhCommandContext = {
  repository: { host: "github.com", owner: "acme", name: "app" },
  threadCwd: "/workspace",
  shellCwd: "/workspace",
  canWrite: true,
};

const toolFor = (command: string, overrides: Partial<GhCommandContext> = {}) =>
  findGhApiUse(command, { ...context, ...overrides })?.tool ?? null;

describe("findGhApiUse", () => {
  it.each([
    ["gh pr view", "pull_request_read"],
    ["gh pr view 12 --json title,state -q .title", "pull_request_read"],
    ["gh pr view --comments", "pull_request_read"],
    ["gh pr checks 12", "pull_request_read"],
    ["gh pr diff 12 --name-only", "pull_request_read"],
    ["gh pr list --state all --limit 5", "pull_request_list"],
    ["gh pr create --title t --body b --draft", "pull_request_create"],
    ['gh pr create -t t -b "$(cat <<\'EOF\'\nbody "quoted"\nEOF\n)"', "pull_request_create"],
    ["gh pr edit 12 --add-label bug", "pull_request_update"],
    ["gh pr ready", "pull_request_update"],
    ["gh pr close 12", "pull_request_update"],
    ["gh pr reopen 12", "pull_request_update"],
    ["gh pr comment 12 --body done", "pull_request_respond"],
    ["gh pr review 12 --approve", "pull_request_review"],
    ["gh pr merge 12 --squash --auto", "pull_request_merge"],
    ["gh issue view 4 --json title,body", "read_issue"],
    ["gh issue edit 4 --add-label bug --remove-label triage", "update_issue_labels"],
    ["gh issue list --state closed -L 10", "list_issues"],
    ["gh issue create -t t -b b -l bug", "create_issue"],
    ["gh issue comment 4 -b done", "comment_on_issue"],
    ["gh issue close 4", "set_issue_state"],
    ["gh issue reopen 4", "set_issue_state"],
    ["FOO=1 gh pr view", "pull_request_read"],
    ["cd apps && gh pr view", "pull_request_read"],
    ["cd /workspace/apps && gh pr view", "pull_request_read"],
    ["git status; gh pr view 2>&1", "pull_request_read"],
    ["gh pr view 12 2>/dev/null", "pull_request_read"],
    ["gh pr view 12 >&2", "pull_request_read"],
    ["gh pr view 12 --json comments --jq '.comments[] | .body'", "pull_request_read"],
    ["gh pr view 12 --json title --jq '.title > \"a\"'", "pull_request_read"],
    ["cat body.md | gh pr view 12", "pull_request_read"],
    ["gh pr view 12 && echo x | wc -l", "pull_request_read"],
    ["gh pr view 12 || true", "pull_request_read"],
    ["(gh pr view 12)", "pull_request_read"],
    ["{ gh pr view 12; } 2>/dev/null", "pull_request_read"],
    ["(true) > out.txt; gh pr view 12", "pull_request_read"],
    ["for n in 1; do gh pr view 12; done", "pull_request_read"],
    ["gh issue view 4", "read_issue"],
    ["gh pr view 12", "pull_request_read"],
    ["gh api repos/acme/app/pulls/12", "pull_request_read"],
    ["gh api /repos/Acme/App/pulls/12 2>/dev/null", "pull_request_read"],
    ["gh api -X GET repos/acme/app/pulls/12", "pull_request_read"],
    ["gh api repos/acme/app/pulls/12 --method=GET", "pull_request_read"],
    ["gh api -XGET repos/acme/app/pulls/12", "pull_request_read"],
    ["gh api 'repos/{owner}/{repo}/pulls/12'", "pull_request_read"],
    ["gh pr merge 12 | cat", "pull_request_merge"],
    ["x=$(gh pr create -t t -b b)", "pull_request_create"],
    ["(gh issue close 4) | cat", "set_issue_state"],
    ["if true; then gh pr view; fi", "pull_request_read"],
    ["/usr/bin/gh pr view", "pull_request_read"],
    ["gh -R acme/app pr view 12", "pull_request_read"],
    ["gh pr view 12 --repo=Acme/App", "pull_request_read"],
    ["gh pr view -Racme/app 12", "pull_request_read"],
    ["GH_REPO=github.com/acme/app gh pr view", "pull_request_read"],
    ["gh pr view https://github.com/acme/app/pull/12", "pull_request_read"],
    ["gh issue view https://github.com/acme/app/issues/4", "read_issue"],
  ])("denies %j in favor of %s", (command, tool) => {
    assert.equal(toolFor(command), tool);
  });

  it.each([
    "gh auth status",
    "gh auth token",
    "gh pr checkout 12",
    "gh repo clone acme/app",
    "gh release create v1",
    "gh workflow run ci.yml",
    "gh label list",
    "gh --version",
    "git commit -m 'gh pr view'",
    'echo "run gh pr view"',
    'git commit -m "$(cat <<\'EOF\'\nfix: "x"\n\ngh pr view\nEOF\n)"',
    "cat <<EOF > notes.md\ngh pr view\nEOF",
    "# gh pr view",
    "grep -r 'gh pr' docs",
  ])("allows %j, which is not a GitHub API call", (command) => {
    assert.isNull(toolFor(command));
  });

  it.each([
    // No tool on main does these jobs.
    "gh repo view",
    "gh run list",
    "gh run view 99 --log",
    "gh run rerun 99",
    "gh issue edit 4 --title t",
    "gh search prs foo",
    "gh release view v1",
    "gh workflow view ci.yml",
    // The tool exists but cannot do what was asked.
    "gh pr view my-branch",
    "gh pr view 12 --json files",
    "gh pr view --web",
    "gh pr checks --watch",
    "gh pr create --fill",
    "gh pr create --fill-first",
    "gh pr create --fill-verbose -t t",
    "gh pr edit 12 --add-reviewer @copilot",
    "gh issue create -t t -b b -a @copilot",
    "gh pr merge 12 --squash > merge.log",
    "gh pr list --author octocat",
    // The tool's `closed` leaves out merged pull requests; gh's includes them.
    "gh pr list --state closed",
    "gh pr list --head my-branch",
    "gh pr list --limit 500",
    "gh pr create --head fork:branch -t t -b b",
    "gh pr create --reviewer octocat -t t -b b",
    "gh pr edit 12 --base main",
    "gh pr merge 12 --squash --delete-branch",
    "gh pr merge 12 -sd",
    "gh pr merge 12 --admin",
    "gh pr close 12 --comment bye",
    "gh issue view",
    "gh issue create -t t -b b -a @me",
    "gh issue close 4 --reason completed",
    "for n in 1 2; do gh pr view $n; done",
  ])("allows %j, which no tool covers", (command) => {
    assert.isNull(toolFor(command));
  });

  it.each([
    "gh pr view 12 > pr.txt",
    "gh pr view 12 >> pr.txt",
    "gh pr view 12 &> pr.txt",
    "gh pr view 12 1>pr.txt",
    "gh pr view 12 >/dev/null",
    "gh pr view 12 -q .title>pr.txt",
    "gh pr view 12 >pr.txt 2>&1",
    "gh pr diff > change.patch",
    "gh pr view 12 | jq .",
    "gh pr view 12 2>&1 | head",
    "gh pr view 12 |& head",
    "gh pr view 2>/dev/null | jq .title",
    "x=$(gh pr view 12)",
    "echo $(true; gh pr view 12)",
    "x=`true; gh pr view 12`",
    "diff <(gh pr view 12) saved.txt",
    "{ gh pr view 12; } > pr.txt",
    "(gh pr view 12) | jq .",
    "( (gh pr view 12) ) > pr.txt",
    "for n in 1; do gh pr view 12; done | wc -l",
    "while true; do gh pr view 12; done > pr.txt",
    "if true; then gh pr view 12; fi >> pr.txt",
    "case x in a) gh pr view 12;; esac",
    "f() { gh pr view 12; }; f | jq .",
    "exec > pr.txt; gh pr view 12",
    "{ gh pr view 12",
    "gh api repos/acme/app/pulls/12 | python3 -c 'import json' > event.json",
    "gh pr view 12 --json comments --jq '[.comments[].body]' | python3 marker.py --previous 12 abc",
    "gh issue view 4 --json body -q .body > body.md",
    "gh issue list --label round --json number > rounds.json",
    "gh issue view 4 --json comments > comments.json",
  ])("allows %j, whose output does not return to the agent as is", (command) => {
    assert.isNull(toolFor(command));
  });

  it.each([
    "gh api -X POST repos/acme/app/statuses/sha",
    "gh api repos/acme/app/pulls/12 -X PATCH",
    "gh api repos/acme/app/pulls/12 --method=DELETE",
    "gh api repos/acme/app/pulls/12 -f title=t",
    "gh api repos/acme/app/pulls/12 -XPOST",
    "gh api repos/acme/app/pulls/12 -X=PATCH",
    "gh api repos/acme/app/pulls/12 --method PUT",
    "gh api repos/acme/app/pulls/12 -F draft=false",
    "gh api repos/acme/app/pulls/12 --field=title=t",
    "gh api repos/acme/app/pulls/12 --raw-field title=t",
    "gh api repos/acme/app/pulls/12 --input body.json",
    "gh api repos/acme/app/pulls/12 -q .head.sha",
    "gh api repos/acme/app/pulls/12 --hostname ghe.example.com",
    "gh api repos/acme/app/pulls",
    "gh api repos/acme/app/pulls/12/files",
    "gh api repos/other/repo/pulls/12",
    "gh api graphql -f query='mutation{addStar(input:{}){clientMutationId}}'",
    "gh api repos/acme/app/contents/.github/ISSUE_TEMPLATE/f -q .content | base64 -d",
    `gh api -X POST repos/acme/app/issues/1/sub_issues -F sub_issue_id="$(gh api repos/acme/app/issues/2 -q .id)"`,
    `gh api -X POST repos/acme/app/issues/1/dependencies/blocked_by -F issue_id="$(gh api repos/acme/app/issues/2 -q .id)"`,
    "gh label create x 2>/dev/null",
    "cd /elsewhere && gh api 'repos/{owner}/{repo}/pulls/12'",
    "GH_REPO=other/repo gh api 'repos/{owner}/{repo}/pulls/12'",
  ])("allows %j, a gh api call no tool replaces", (command) => {
    assert.isNull(toolFor(command));
  });

  it("names how to close and reopen an issue with state names the tool accepts", () => {
    assert.include(findGhApiUse("gh issue close 4", context)?.reason, '"Completed"');
    assert.include(findGhApiUse("gh issue reopen 4", context)?.reason, '"Open"');
  });

  it.each([
    "gh -R other/repo pr view",
    "gh pr view 12 --repo other/repo",
    "GH_REPO=other/repo gh pr view",
    "export GH_REPO=other/repo && gh pr view",
    "GH_HOST=ghe.example.com gh pr view",
    "gh -R ghe.example.com/acme/app pr view",
    "gh pr view https://github.com/other/repo/pull/12",
    "gh issue view https://github.com/acme/app/pull/12",
    "gh -R $REPO pr view",
    "cd /elsewhere && gh pr view",
    "cd .. && gh pr view",
    "cd ~/other && gh pr view",
    "pushd /elsewhere && gh pr view",
    "GH_TOKEN=$BOT gh pr review 12 --approve",
    "GITHUB_TOKEN=x gh pr view",
    "GH_ENTERPRISE_TOKEN=x gh pr view",
    "GITHUB_ENTERPRISE_TOKEN=x gh pr view",
    "GH_CONFIG_DIR=/other gh pr comment 12 -b x",
    "GIT_DIR=/other/.git gh pr comment 12 -b x",
    "GIT_WORK_TREE=/other gh pr view",
    "export GH_TOKEN=x; gh pr view",
  ])("allows %j, which may target another repository", (command) => {
    assert.isNull(toolFor(command));
  });

  it("allows commands run from a shell outside the thread's directory", () => {
    assert.isNull(toolFor("gh pr view", { shellCwd: "/tmp/other" }));
    assert.isNull(toolFor("gh pr view", { shellCwd: "/workspace-other" }));
    assert.equal(toolFor("gh pr view", { shellCwd: "/workspace/apps" }), "pull_request_read");
  });

  it("denies only reads where the thread's write tools are refused", () => {
    assert.equal(toolFor("gh pr view", { canWrite: false }), "pull_request_read");
    assert.equal(toolFor("gh issue list", { canWrite: false }), "list_issues");
    for (const command of [
      "gh pr create -t t -b b",
      "gh pr merge 12 --squash",
      "gh pr comment 12 -b x",
      "gh issue close 4",
    ]) {
      assert.isNull(toolFor(command, { canWrite: false }), command);
    }
  });

  it.each([
    "gh pr merge 12 --squash && gh pr view 12 --json state",
    "git push -u origin b && gh pr create -t t -b b && gh pr view --json url",
    "gh pr checks 12 && gh pr merge 12 --squash",
    "gh issue edit 4 --add-label x && gh issue view 4",
    "gh api -X POST repos/acme/app/statuses/sha && gh pr view 12",
    "gh pr view 12; gh api repos/acme/app/pulls/12 -f title=t",
    "gh pr view 12 && gh run rerun 99",
    "gh pr view 12 && timeout 60 gh pr merge 12",
    'gh pr view 12 && bash -c "gh pr merge 12"',
    'gh pr view 12 && url="$(gh pr create -t t -b b)"',
    "gh pr view 12 && url=`gh pr create -t t -b b`",
    "gh pr view 12 && bash -c 'GH_TOKEN=x gh pr merge 12'",
    "gh pr view 12 && bash -c 'if true; then gh pr merge 12; fi'",
    "gh pr view 12 && bash -c 'timeout 5 gh pr merge 12'",
    "gh pr view 12 && eval 'command gh pr merge 12'",
    "gh pr view 12 && bash -c 'timeout 5 /usr/bin/gh pr merge 12'",
    "bash <<'EOS'\ngh pr merge 12\nEOS\ngh pr view 12",
  ])("runs %j as typed where writes are not steered", (command) => {
    assert.isNull(toolFor(command, { canWrite: false }));
  });

  it.each([
    "gh pr view 12 && gh pr checks 12",
    "gh pr view 12 && gh api repos/acme/app/pulls/12",
    "x=$(gh pr view 12 -q .number); gh issue view 4",
    'gh pr view 12 && echo "run gh pr merge later"',
    "cat <<EOF | gh pr view 12\nnotes\nEOF",
  ])("still steers %j, which only reads, where writes are not steered", (command) => {
    assert.isNotNull(toolFor(command, { canWrite: false }));
  });

  it("says that nothing in a denied command ran", () => {
    for (const command of ["git push && gh pr view", "gh api repos/acme/app/pulls/12"]) {
      assert.include(
        findGhApiUse(command, context)?.reason,
        "Nothing in this command ran; rerun the rest without this call.",
      );
    }
  });

  it.each([
    ["gh pr view", null],
    ["cd /workspace && gh pr view", null],
    ["cd apps && gh pr view", "/workspace/apps"],
    ["cd .claude/worktrees/x && gh pr view", "/workspace/.claude/worktrees/x"],
    ["cd vendor && cd sub && gh pr view 3", "/workspace/vendor/sub"],
    ["cd /workspace/vendor/sub && gh pr view 3", "/workspace/vendor/sub"],
    ["cd .claude/worktrees/x && gh pr merge --squash", "/workspace/.claude/worktrees/x"],
  ])("reports where %j runs, for its checkout to be looked up", (command, directory) => {
    assert.strictEqual(findGhApiUse(command, context)?.directory, directory);
  });

  it("reports a shell already below the thread's directory", () => {
    const shellCwd = "/workspace/.claude/worktrees/x";
    assert.equal(findGhApiUse("gh pr view", { ...context, shellCwd })?.directory, shellCwd);
  });

  it.each([
    ["cd .claude/worktrees/x && (cd /workspace && ls); gh pr view", "/workspace"],
    ["cd .claude/worktrees/x && (cd /workspace && ls); gh pr merge --squash", "/workspace"],
    ["x=$(cd /workspace && pwd); gh pr view", "/workspace/.claude/worktrees/x"],
    ["cd /workspace & gh pr view", "/workspace/.claude/worktrees/x"],
    ["{ cd /workspace; } | cat; gh pr view", "/workspace/.claude/worktrees/x"],
    ["test -f a && cd /workspace; gh pr merge --squash", "/workspace/.claude/worktrees/x"],
    [
      "git submodule update --init vendor/sub && cd vendor/sub && gh pr comment 3 -b x",
      "/workspace",
    ],
    ["if true; then cd /workspace; fi; gh pr view", "/workspace/.claude/worktrees/x"],
    ["true || { cd /workspace; }; gh pr view", "/workspace/.claude/worktrees/x"],
    ["cd x || cd y; gh pr view", "/workspace"],
    ["x=` cd /workspace `; gh pr merge --squash", "/workspace/.claude/worktrees/x"],
    ["{ cd /elsewhere; gh pr comment 12 -b x; }", "/workspace"],
    ["if cd /elsewhere; then gh pr view 12; fi", "/workspace"],
    ["cd /workspace || gh pr merge --squash", "/workspace/.claude/worktrees/x"],
  ])("allows %j, whose cd may not move the shell that runs gh", (command, shellCwd) => {
    assert.isNull(toolFor(command, { shellCwd }));
  });

  it("leaves a cd alone when the thread has no directory to check it against", () => {
    assert.isNull(toolFor("cd apps && gh pr view", { threadCwd: null }));
    assert.equal(toolFor("gh pr view", { threadCwd: null }), "pull_request_read");
  });

  it.each([
    ["gh pr view", "omit it for the thread's branch"],
    ["gh pr list --author @me", '`involvement: "authored"`'],
    ["gh pr create -t t -b b -l bug", "`labels`"],
    ["gh issue create -t t -b b -l bug", "`labels`"],
    ["gh issue create -t t -b b -a octocat", "`assignees`"],
    ["gh pr review 12 --approve", "`expectedHeadSha`"],
  ])("tells how to make the whole call for %j", (command, expected) => {
    assert.include(findGhApiUse(command, context)?.reason, expected);
  });

  it.each([
    ["gh pr view 57", "`number: 57`"],
    ["gh pr checks 57", "`number: 57`"],
    ["gh pr close 57", "`number: 57`"],
    ["gh pr merge https://github.com/acme/app/pull/57/ --squash", "`number: 57`"],
    ["gh issue view 4", "https://github.com/acme/app/issues/4"],
    ["gh issue close https://github.com/acme/app/issues/4", "https://github.com/acme/app/issues/4"],
  ])("keeps the target that %j names", (command, expected) => {
    assert.include(findGhApiUse(command, context)?.reason, expected);
  });

  it("says which pull request a write without a target acts on", () => {
    const close = findGhApiUse("gh pr close", context)?.reason;
    assert.include(close, "the thread's branch's pull request");
    assert.notInclude(close, "number:");
    assert.notInclude(findGhApiUse("gh pr create -t t -b b", context)?.reason, "branch's");
  });

  it("marks as reads exactly the tools a supervised thread pre-approves", () => {
    for (const row of GH_TOOL_ROWS) {
      assert.equal(
        CLAUDE_SUPERVISED_AHRENA_MCP_ALLOWED_TOOLS.includes(`mcp__ahrena-code__${row.tool}`),
        !row.writes,
        row.command,
      );
    }
  });

  it("leaves a command over 8 KB alone rather than scan it", () => {
    assert.isNull(toolFor(`gh pr view # ${"x".repeat(8 * 1024)}`));
    assert.equal(toolFor(`gh pr view # ${"x".repeat(1024)}`), "pull_request_read");
  });

  it("names the replacing tool and how to address it", () => {
    const view = findGhApiUse("gh pr checks 12", context);
    assert.include(view?.reason, "mcp__ahrena-code__pull_request_read");
    assert.include(view?.reason, "`gh pr checks`");
    assert.include(view?.reason, "checks");
    assert.include(
      findGhApiUse("gh issue view 4", context)?.reason,
      "https://github.com/acme/app/issues/",
    );
    assert.include(findGhApiUse("gh issue create -t t -b b", context)?.reason, "acme/app");
  });
});

describe("ghApiGuardRules", () => {
  const listed = (rules: string, command: string) => {
    const [group, verb] = command.split(" ");
    return new RegExp(`^${group} (?:[a-z]+\\|)*${verb}[|:,]`, "m").test(rules);
  };

  it.each([true, false])("names what the hook denies and nothing else (writes: %s)", (canWrite) => {
    const rules = ghApiGuardRules(canWrite);
    for (const row of GH_TOOL_ROWS) {
      const denied = canWrite || !row.writes;
      assert.equal(listed(rules, row.command), denied, row.command);
      const verb = row.command.split(" ")[1];
      const templated =
        row.tool === `pull_request_${verb}` && rules.includes("pull_request_<verb>");
      if (denied) assert.isTrue(templated || rules.includes(row.tool), row.tool);
    }
    assert.include(rules, "api repos/{owner}/{repo}/pulls/N");
    assert.include(rules, "piped, redirected or captured reads");
    assert.include(rules, "Other calls");
    assert.notInclude(rules, "approval");
  });
});
