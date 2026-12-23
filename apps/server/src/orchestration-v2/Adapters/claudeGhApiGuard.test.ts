import { assert, describe, it } from "@effect/vitest";

import { CLAUDE_SUPERVISED_AHRENA_MCP_ALLOWED_TOOLS } from "./ClaudeAdapter.ts";
import { findGhApiUse, ghApiGuardRules, GH_TOOL_ROWS } from "./claudeGhApiGuard.ts";

const context = {
  repository: { host: "github.com", owner: "acme", name: "app" },
  threadCwd: "/workspace",
  shellCwd: "/workspace",
  canWrite: true,
};

const toolFor = (command: string, overrides: Partial<typeof context> = {}) =>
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
    ["gh issue list --state closed -L 10", "list_issues"],
    ["gh issue create -t t -b b -l bug", "create_issue"],
    ["gh issue comment 4 -b done", "comment_on_issue"],
    ["gh issue close 4", "set_issue_state"],
    ["gh issue reopen 4", "set_issue_state"],
    ["FOO=1 gh pr view", "pull_request_read"],
    ["cd apps && gh pr view", "pull_request_read"],
    ["cd /workspace/apps && gh pr view", "pull_request_read"],
    ["git status; gh pr view 2>&1", "pull_request_read"],
    ["gh pr view 2>/dev/null | jq .title", "pull_request_read"],
    ["gh pr view >/dev/null", "pull_request_read"],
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
    "gh issue edit 4 --add-label bug",
    "gh search prs foo",
    "gh release view v1",
    "gh workflow view ci.yml",
    // The tool exists but cannot do what was asked.
    "gh pr view my-branch",
    "gh pr view 12 --json files",
    "gh pr view --web",
    "gh pr checks --watch",
    "gh pr diff > change.patch",
    "gh pr create --fill",
    "gh pr create --fill-first",
    "gh pr create --fill-verbose -t t",
    "gh pr edit 12 --add-reviewer @copilot",
    "gh issue create -t t -b b -a @copilot",
    "gh pr list --author octocat",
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

  it("allows gh api with a write method, which has no replacement tool", () => {
    assert.isNull(toolFor("gh api -X POST repos/acme/app/issues -f title=t"));
    assert.isNull(toolFor("gh api repos/acme/app/pulls"));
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
  ])("allows %j, which may target another repository", (command) => {
    assert.isNull(toolFor(command));
  });

  it("names how to close and reopen an issue with state names the tool accepts", () => {
    assert.include(findGhApiUse("gh issue close 4", context)?.reason, '"Completed"');
    assert.include(findGhApiUse("gh issue reopen 4", context)?.reason, '"Open"');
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

  it("marks as reads exactly the tools a supervised thread pre-approves", () => {
    for (const row of GH_TOOL_ROWS) {
      assert.equal(
        CLAUDE_SUPERVISED_AHRENA_MCP_ALLOWED_TOOLS.includes(`mcp__ahrena-code__${row.tool}`),
        !row.writes,
        row.command,
      );
    }
  });

  it("leaves a command over 32 KB alone rather than scan it", () => {
    assert.isNull(toolFor(`gh pr view # ${"x".repeat(32 * 1024)}`));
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
  it.each([true, false])("names what the hook denies and nothing else (writes: %s)", (canWrite) => {
    const rules = ghApiGuardRules(canWrite);
    for (const row of GH_TOOL_ROWS) {
      const denied = canWrite || !row.writes;
      assert.equal(rules.includes(`\`gh ${row.command}\``), denied, row.command);
      if (denied) assert.include(rules, `\`${row.tool}\``);
    }
  });
});
