// oxlint-disable effecttsgo/node-builtin-import -- A real temp directory with a symlink, which the guard reads synchronously.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import {
  OrchestrationV2TurnItem,
  NodeId,
  MessageId,
  RunId,
  ThreadId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";

import {
  AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT,
  AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT,
  AUTO_ANSWER_AGENT_REFUSAL,
  AUTO_ANSWER_ENVIRONMENT_REFUSAL,
  AUTO_ANSWER_REFUSAL,
  AUTO_ANSWER_THREAD_REFUSAL,
  AUTO_EXPORT_REFUSAL,
  AUTO_RESTRICTED_WRITE_REFUSAL,
  AUTO_READ_ONLY_ACCEPTED_EXAMPLES,
  AUTO_READ_ONLY_REFUSED_EXAMPLES,
  AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION,
  AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION,
  AUTO_COORDINATION_NO_ACTION_INSTRUCTION,
  AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION,
  AUTO_SEND_NO_BODY_REFUSAL,
  AUTO_SEND_REFUSAL,
  autoAnswerGuardFor,
  autoInteractionAnswer,
  autoInteractionApprovedDraft,
  autoRunCarriesGuard,
  hasAutoSpecialistAction,
  isAutoSpecialistAction,
  makeAutoAnswerGuard,
  autoInteractionAllowsCompletion,
  autoInteractionPermitsCoordinatorWork,
} from "./autoOutcome.ts";
import {
  AWS_READ_ONLY_GETS,
  AWS_READ_ONLY_OPERATIONS,
  isReadOnlyShellCommand,
} from "./readOnlyShell.ts";

const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

// A hermetic checkout and home for the read-only shell check; nothing reads the real home.
const fixtureBase = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "auto-outcome-")),
);
const CHECKOUT = NodePath.join(fixtureBase, "checkout");
const FIXTURE_HOME = NodePath.join(fixtureBase, "home");
// The session scratchpad: a working directory that is in no git work tree.
const SCRATCH_STATE = NodePath.join(fixtureBase, "state", "scratch");
const SCRATCH = NodePath.join(SCRATCH_STATE, "2026-12-15-make-a-list-9f9f");
const ATTACHMENTS = NodePath.join(fixtureBase, "attachments");
const TMP = NodePath.join(fixtureBase, "tmp");
const WRITE_ROOTS = {
  home: FIXTURE_HOME,
  scratchRoot: SCRATCH_STATE,
  attachmentsDir: ATTACHMENTS,
  tmpDirs: [TMP],
};

beforeAll(() => {
  NodeFS.mkdirSync(NodePath.join(CHECKOUT, "src"), { recursive: true });
  NodeChildProcess.execFileSync("git", ["init", "--quiet", CHECKOUT], { stdio: "ignore" });
  for (const directory of [
    NodePath.join(SCRATCH, "sub"),
    NodePath.join(FIXTURE_HOME, "Downloads"),
    NodePath.join(FIXTURE_HOME, "Documents"),
    NodePath.join(FIXTURE_HOME, ".aws"),
    NodePath.join(FIXTURE_HOME, ".claude", "hooks"),
    ATTACHMENTS,
    TMP,
    NodePath.join(fixtureBase, "elsewhere"),
  ])
    NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.symlinkSync(CHECKOUT, NodePath.join(SCRATCH, "to-checkout"));
  NodeFS.symlinkSync(NodePath.join(fixtureBase, "elsewhere"), NodePath.join(SCRATCH, "to-outside"));
  NodeFS.mkdirSync(NodePath.join(FIXTURE_HOME, ".ahrena-code", "userdata", "logs"), {
    recursive: true,
  });
});

afterAll(() => {
  NodeFS.rmSync(fixtureBase, { recursive: true, force: true });
});

const driver = ProviderDriverKind.make("codex");

// The coordinator's provider stamps a native reference on every item it produces.
const providerRef = { driver, nativeId: "native-item", strength: "strong" } as const;

// The file changes below are produced by this driver, the only one whose `create` Ahrena credits.
const claudeRef = {
  driver: ProviderDriverKind.make("claudeAgent"),
  nativeId: "native-item",
  strength: "strong",
} as const;

const item = (toolName: string, input: unknown = {}) =>
  decodeItem({
    id: "item-1",
    threadId: "thread-1",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: providerRef,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-11T00:00:00Z"),
    type: "dynamic_tool",
    toolName,
    input,
  });

describe("Auto coordination tools", () => {
  it.each([
    "orchestrator_capabilities",
    "task_status",
    "delegate_task",
    "task_cancel",
    "send_to_user",
    "create_threads",
    "ahrena_thread_launch",
    "ahrena_thread_read",
    "ahrena_thread_list",
    "ahrena_thread_send",
    "ahrena_thread_wait",
    "ahrena_background_wait",
    "ahrena_thread_read",
    "ahrena_thread_send",
  ])("keeps the app's own %s tool as coordination in every provider's naming", (name) => {
    for (const toolName of [
      name,
      `mcp__ahrena-code__${name}`,
      `mcp__t3-code__${name}`,
      `ahrena-code-direct.${name}`,
    ])
      expect(isAutoSpecialistAction(item(toolName)), toolName).toBe(false);
    expect(isAutoSpecialistAction(item("tool_call", { name }))).toBe(false);
  });

  it.each(["tool_search", "ToolSearch", "mcp__ahrena-code__tool_search"])(
    "keeps tool search %s as coordination",
    (name) => {
      expect(isAutoSpecialistAction(item(name))).toBe(false);
    },
  );

  it("counts a tool of an external server, even one named like an app tool, as work", () => {
    expect(isAutoSpecialistAction(item("mcp__slack__search"))).toBe(true);
    expect(isAutoSpecialistAction(item("mcp__linear__delegate_task"))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", { name: "mcp__slack__search" }))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", {}))).toBe(true);
    expect(isAutoSpecialistAction(item("brand_new_third_party_tool"))).toBe(true);
  });
});

describe("Auto turn item provenance", () => {
  const command = (overrides: Record<string, unknown>) =>
    decodeItem({
      ...item("task_status"),
      type: "command_execution",
      input: "pnpm test",
      exitCode: 0,
      ...overrides,
    });

  it.each(["command_execution", "file_change", "web_search"] as const)(
    "counts a %s the coordinator's provider produced as specialist work",
    (type) => {
      const base = { ...item("task_status"), type };
      const produced =
        type === "command_execution"
          ? { input: "pnpm test" }
          : type === "file_change"
            ? { fileName: "billing.ts" }
            : { query: "billing" };
      expect(isAutoSpecialistAction(decodeItem({ ...base, ...produced }))).toBe(true);
    },
  );

  it.each([undefined, "local_pending", "local_ready", "effects_possible"] as const)(
    "never counts a server-owned workspace preparation (%s)",
    (workspacePreparation) => {
      const runId = RunId.make("run");
      const preparation = command({
        id: derive.turnItemFromProviderItem({
          driver,
          nativeItemId: `workspace-preparation:${runId}`,
        }),
        threadId: ThreadId.make("thread"),
        runId,
        nodeId: NodeId.make("root"),
        nativeItemRef: null,
        title: "Workspace ready",
        input: "Preparing workspace",
        ...(workspacePreparation === undefined ? {} : { workspacePreparation }),
      });
      expect(isAutoSpecialistAction(preparation)).toBe(false);
    },
  );

  it("does not let a provider-produced command borrow the preparation marker", () => {
    expect(
      isAutoSpecialistAction(
        command({ title: "Workspace ready", workspacePreparation: "local_ready" }),
      ),
    ).toBe(true);
  });

  it("never counts a server-owned tool item, whatever its name", () => {
    expect(
      isAutoSpecialistAction(decodeItem({ ...item("slack_search"), nativeItemRef: null })),
    ).toBe(false);
  });
});

describe("Auto specialist action, read-only lookups", () => {
  const produced = (fields: Record<string, unknown>) =>
    decodeItem({ ...item("task_status"), ...fields });
  const command = (input: unknown) => produced({ type: "command_execution", input, exitCode: 0 });

  it.each(["gh issue list -R o/r", "pwd"])(
    "#478/AC-5 does not count the read-only command %j as specialist work",
    (input) => {
      expect(isAutoSpecialistAction(command(input))).toBe(false);
    },
  );

  it.each([
    "/bin/zsh -lc 'gh issue list -R o/r'",
    '/bin/bash -lc "pwd && echo done"',
    "zsh -c 'gh pr view 12'",
  ])("#478/AC-5 does not count the Codex-shaped read-only command %j", (input) => {
    expect(isAutoSpecialistAction(command(input))).toBe(false);
  });

  it.each([
    "/bin/zsh -lc 'gh issue create -R o/r --title x'",
    "/bin/zsh -lc 'ls > file'",
    "/bin/zsh -lc 'ls'; rm x",
    "/bin/zsh -lc 'ls' extra",
    "/bin/zsh -lc ls",
    "/bin/zsh -lc 'find . -exec rm {} \\;'",
  ])("#478/AC-5 #478/AC-7 still counts the Codex-shaped command %j as specialist work", (input) => {
    expect(isAutoSpecialistAction(command(input))).toBe(true);
  });

  it.each([
    "ls",
    "cat README.md",
    "rg foo",
    "git log --oneline",
    "git status | head",
    "cat ~/.aws/credentials",
    "cat /etc/passwd",
  ])(
    "#478/AC-5 counts the file read %j as specialist work, since the item names no checkout",
    (input) => {
      expect(isAutoSpecialistAction(command(input))).toBe(true);
    },
  );

  const inCheckout = { cwd: CHECKOUT, home: FIXTURE_HOME } as const;

  it.each([
    "ls -la src",
    "cat README.md",
    "git -C src log --oneline",
    "git log --oneline",
    "git status | head",
  ])("#478/AC-5 does not count the file read %j when the run's directory is known", (input) => {
    expect(isAutoSpecialistAction(command(input), inCheckout)).toBe(false);
    expect(isAutoSpecialistAction(command(`/bin/zsh -lc '${input}'`), inCheckout)).toBe(false);
  });

  it.each([
    "cat .env",
    "cat /etc/passwd",
    "ls ~",
    "grep -rn foo src",
    "rg --hidden foo",
    "git show HEAD:.env",
    "git -C /etc log -p",
    "ls > out.txt",
  ])("#478/AC-5 #478/AC-7 counts %j as specialist work even with the run's directory", (input) => {
    expect(isAutoSpecialistAction(command(input), inCheckout)).toBe(true);
  });

  it.each(["rg TODO src", "rg TODO src | head -20", "rg foo", "rg --files"])(
    "#478/AC-5 counts the rg command %j as specialist work even with the run's directory",
    (input) => {
      expect(isAutoSpecialistAction(command(input), inCheckout)).toBe(true);
      expect(isAutoSpecialistAction(command(`/bin/zsh -lc '${input}'`), inCheckout)).toBe(true);
    },
  );

  it("#478/AC-5 does not count a file_search item as specialist work", () => {
    expect(isAutoSpecialistAction(produced({ type: "file_search", query: "billing" }))).toBe(false);
  });

  it.each([
    "gh issue create -R o/r --title x",
    "gh api -X POST repos/o/r/issues",
    "ls > file",
    "find . -exec rm {} \\;",
    "pnpm test",
    "ls; rm -rf x",
    "",
  ])("#478/AC-5 #478/AC-7 still counts the command %j as specialist work", (input) => {
    expect(isAutoSpecialistAction(command(input))).toBe(true);
  });

  it("#478/AC-5 still counts a file change and a web search as specialist work", () => {
    expect(isAutoSpecialistAction(produced({ type: "file_change", fileName: "a.ts" }))).toBe(true);
    expect(isAutoSpecialistAction(produced({ type: "web_search", query: "billing" }))).toBe(true);
  });

  it("#478/AC-5 keeps a server-owned command out of the count, read-only or not", () => {
    expect(isAutoSpecialistAction({ ...command("gh issue create"), nativeItemRef: null })).toBe(
      false,
    );
  });
});

describe("Auto coordination instructions", () => {
  it.each([
    ["no action", AUTO_COORDINATION_NO_ACTION_INSTRUCTION],
    ["held, no action", AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION],
    ["topics, no action", AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION],
    ["held topics, no action", AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION],
    ["administrative", AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT],
    ["administrative topics", AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT],
  ])("#478/AC-6 lets the %s turn read and keeps writes and sends forbidden", (_name, text) => {
    expect(text).toContain("read-only shell lookups");
    expect(text).toContain("gh api of an endpoint path with GET only");
    expect(text).toContain("aws describe-* and list-* operations only from this closed list");
    expect(text).not.toContain("get- operations");
    expect(text).not.toContain("no operation named for");
    expect(text).toContain(
      "cognito-idp describe-user-pool-client, lambda list-functions, ecs describe-task-definition and ec2 describe-instance-attribute are not on it",
    );
    expect(text).toContain("no file:// or fileb:// value");
    expect(text).toContain("--with-decryption, --cli-input-json, --cli-input-yaml, --debug");
    expect(text).toContain("--endpoint-url");
    expect(text).toContain("ls, cat, head, tail");
    expect(text).not.toContain("jq with an inline filter");
    expect(text).toContain("gh --jq filters that name env, ENV, include or import are refused");
    expect(text).toContain(".env, .envrc, credentials, token, secret");
    expect(text).toContain(".pypirc, .npmrc, .pgpass, .dev.vars, *.tfstate, *.tfstate.backup");
    expect(text).toContain("*.tfvars, *.pfx, *.jks, *.keystore, kubeconfig)");
    expect(text).toContain(
      "the working directory, and only when it is inside a git checkout, is the only read root",
    );
    expect(text).toContain(
      "ls, cat, head, tail and wc read only paths inside the working directory",
    );
    expect(text).toContain("no path through /proc, /dev/fd or /dev/stdin");
    expect(text).toContain("such as awk, sed, perl, python, node or ruby, is refused");
    expect(text).toContain("not even 2>&1 or 2>/dev/null");
    expect(text).toContain("write the whole call on one line, with no newline between commands");
    expect(text).toContain("no $, backticks or backslashes");
    expect(text).toContain("not even a line continuation or an escape inside double quotes");
    expect(text).toContain("no unquoted globs, braces or parentheses");
    expect(text).toContain("counts as work and fails this turn");
    expect(text).toContain(
      "must not change files other than the files for the user allowed below, run commands that write, or send messages",
    );
    expect(text).not.toContain("must not run commands, change files");
  });

  it.each([
    ["no action", AUTO_COORDINATION_NO_ACTION_INSTRUCTION],
    ["held, no action", AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION],
    ["topics, no action", AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION],
    ["held topics, no action", AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION],
    ["administrative", AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT],
    ["administrative topics", AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT],
  ])("#478/AC-6 pins the %s text to the read-only check", (_name, text) => {
    expect(AUTO_READ_ONLY_ACCEPTED_EXAMPLES.length).toBeGreaterThan(0);
    expect(AUTO_READ_ONLY_REFUSED_EXAMPLES.length).toBeGreaterThan(0);
    for (const example of AUTO_READ_ONLY_ACCEPTED_EXAMPLES) {
      expect(text).toContain(`\`${example}\``);
      expect(isReadOnlyShellCommand(example, { cwd: CHECKOUT, home: FIXTURE_HOME })).toBe(true);
    }
    for (const example of AUTO_READ_ONLY_REFUSED_EXAMPLES) {
      expect(text).toContain(`\`${example}\``);
      expect(isReadOnlyShellCommand(example, { cwd: CHECKOUT, home: FIXTURE_HOME })).toBe(false);
    }
    for (const entry of AWS_READ_ONLY_OPERATIONS) {
      expect(text).toContain(`aws ${entry}`);
      expect(isReadOnlyShellCommand(`aws ${entry}`)).toBe(true);
    }
  });

  it.each([
    "gh run list -w",
    "rg TODO src | head -20",
    "rg foo",
    "tail --retry log",
    "git diff -O out",
    "jq -nf prog.jq",
    "grep -r foo /",
    "cat /proc/self/environ",
    "cat ~/.aws/credentials",
    "cat /etc/passwd",
    "grep -R foo .",
    "grep -rn foo src",
    "git show HEAD:.env",
    "git -C /etc log -p",
    "git diff /dev/null ~/.config/gh/hosts.yml",
    "git diff --no-index /dev/null ~/.ssh/id_ed25519",
    "git diff -- ../../../../../.config/gh/hosts.yml /dev/null",
    "cat .git/config",
    "git config --get remote.origin.url",
    "git ls-files",
    "git diff . ../other",
    "git -C .. diff repoA other",
    "cat .git/modules/sub/config",
    "cat ~/Workspace/proj/a.txt",
    "ls /var/log",
    "aws cognito-idp describe-user-pool-client --user-pool-id p --client-id c",
    "aws lambda list-functions",
    "aws ecs describe-task-definition --task-definition t",
    "aws ec2 describe-instance-attribute --instance-id i-1 --attribute userData",
  ])("#478/AC-6 names %j as refused in every text, and the check refuses it", (example) => {
    expect(AUTO_READ_ONLY_REFUSED_EXAMPLES).toContain(example);
    expect(isReadOnlyShellCommand(example, { cwd: CHECKOUT, home: FIXTURE_HOME })).toBe(false);
    for (const text of [
      AUTO_COORDINATION_NO_ACTION_INSTRUCTION,
      AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT,
    ]) {
      expect(text).toContain(`\`${example}\``);
    }
  });

  it("#478/AC-6 lists rg among the refused examples and as an allowed reader nowhere", () => {
    expect(AUTO_READ_ONLY_REFUSED_EXAMPLES).toContain("rg TODO src | head -20");
    expect(AUTO_READ_ONLY_ACCEPTED_EXAMPLES.some((example) => /\brg\b/.test(example))).toBe(false);
    for (const text of [
      AUTO_COORDINATION_NO_ACTION_INSTRUCTION,
      AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT,
    ]) {
      expect(text).toContain("`rg TODO src | head -20`");
      expect(text).toContain(
        "ls, cat, head, tail and wc read only paths inside the working directory",
      );
      expect(text).not.toContain("and rg read only");
      expect(text).not.toContain("rg skips");
      expect(text).not.toContain("gitignored");
      expect(text).not.toContain("rg is the recursive search");
      expect(text).not.toContain("rg without --pre");
    }
  });

  it("#478/AC-6 names the one read root and the secret names the check applies", () => {
    for (const text of [AUTO_COORDINATION_NO_ACTION_INSTRUCTION]) {
      expect(text).toContain(
        "the working directory, and only when it is inside a git checkout, is the only read root",
      );
      expect(text).not.toContain("the working directory, ~/Workspace");
      expect(text).toContain("another directory of ~/Workspace, /var/log and ~/.ahrena-code");
      expect(text).toContain("symlink");
      expect(text).toContain(".env");
      expect(text).toContain("any path with a .git segment");
      expect(text).toContain("no rg, grep, find or standalone jq");
      expect(text).not.toContain("jq with an inline filter");
    }
  });

  it("#478/AC-6 names each exclusion the check applies to gh run, git diff and tail", () => {
    for (const text of [AUTO_COORDINATION_NO_ACTION_INSTRUCTION]) {
      expect(text).toContain("no --web, --watch, -w or -W");
      expect(text).toContain("tail without -f, -F, --follow or --retry");
      expect(text).toContain("git log, show, status and diff, and no other git subcommand");
      expect(text).toContain("no --output, --ext-diff, --textconv, --no-index or -O");
      expect(text).toContain(
        "every git operand and any -C directory must resolve inside the working directory",
      );
      expect(text).toContain("a REV:path or a path argument under a secret name is refused");
    }
  });

  it("#478/AC-6 promises no get operation beyond the allowlist, and no secret read", () => {
    expect(AWS_READ_ONLY_GETS.length).toBeGreaterThan(0);
    for (const text of [AUTO_COORDINATION_NO_ACTION_INSTRUCTION]) {
      const named = [...text.matchAll(/aws ([a-z0-9-]+ get-[a-z0-9-]+)/g)].map((m) => m[1]);
      for (const entry of named) {
        if (AUTO_READ_ONLY_REFUSED_EXAMPLES.some((example) => example.includes(entry ?? "")))
          continue;
        expect(AWS_READ_ONLY_GETS).toContain(entry);
      }
    }
  });

  it("#478/AC-6 keeps the routing and held-request clauses", () => {
    expect(AUTO_COORDINATION_NO_ACTION_INSTRUCTION).toContain("ahrena_thread_send");
    expect(AUTO_COORDINATION_NO_ACTION_INSTRUCTION).toContain("delegate_task");
    expect(AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION).toContain("pending or refused");
    expect(AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION).not.toContain("ahrena_thread_send");
    for (const text of [
      AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION,
      AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION,
      AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT,
    ])
      expect(text).toContain("This limit does not apply to the remaining topics");
  });
});

it.each(["answer", "consult", "continue", "delegate", "blocked"] as const)(
  "preserves the durable %s decision after a status observation",
  (action) => {
    const interaction = {
      taskId: NodeId.make("task"),
      kind: "status" as const,
      runtimeDecision: {
        requestId: MessageId.make("request"),
        action,
        context: "Accepted by runtime",
      },
    };
    expect(autoInteractionAllowsCompletion(interaction)).toBe(true);
    expect(autoInteractionAllowsCompletion(interaction, false)).toBe(
      action === "delegate" || action === "continue",
    );
  },
);

it.each(["answer", "consult", "continue", "delegate", "blocked"] as const)(
  "lets the coordinator's own tool actions stand under an answer or an accepted specialist task (%s)",
  (action) => {
    const interaction = {
      taskId: NodeId.make("task"),
      kind: "status" as const,
      runtimeDecision: {
        requestId: MessageId.make("request"),
        action,
        context: "Accepted by runtime",
      },
    };
    expect(autoInteractionPermitsCoordinatorWork(interaction, "request")).toBe(
      action === "answer" || action === "delegate" || action === "continue",
    );
    expect(autoInteractionPermitsCoordinatorWork(interaction, "another-request")).toBe(false);
  },
);

const CWD = "/w";
const noChildren = async () => false;
const LOCAL_ENVIRONMENT = "environment-local";

const bash = (command: string) => ["Bash", { command }] as const;
const relay = (name: string, args: unknown = {}) =>
  ["mcp__ahrena-code__tool_call", { name, arguments: args }] as const;

type Call = readonly [string, unknown];

// Work a direct answer does on its own word.
const ALLOWED_CALLS: ReadonlyArray<Call> = [
  bash("mkdir -p apps/new && mv src/a.ts src/b.ts"),
  bash("vp test run src/a.test.ts"),
  bash("git add -A && git commit -m 'fix: typo'"),
  bash("git switch -c fix/typo && git stash push"),
  ["Edit", { file_path: "src/a.ts", old_string: "a", new_string: "b" }],
  ["Write", { file_path: "/w/.hidden" }],
  ["MultiEdit", { file_path: "src/a.ts" }],
  ["NotebookEdit", { notebook_path: "n.ipynb" }],
  ["Read", { file_path: "src/a.ts" }],
  ["Skill", { skill: "x" }],
  ["TaskStop", {}],
  ["ExitWorktree", { action: "keep" }],
  ["Monitor", { command: "tail -f log" }],
  ["Agent", { subagent_type: "web-fetch", run_in_background: false, prompt: "p" }],
  ["Task", { subagent_type: "web-fetch", run_in_background: false, prompt: "p" }],
  ["mcp__claude_ai_Slack__slack_read_thread", {}],
  ["mcp__railway__list_deployments", { environmentId: "prod" }],
  ["mcp__ahrena-code__delegate_task", {}],
  ["mcp__ahrena-code__delegate_task", { target: { environmentId: LOCAL_ENVIRONMENT } }],
  relay("delegate_task", { target: { environmentId: LOCAL_ENVIRONMENT } }),
  relay("list_issues"),
  ["Glob", { pattern: "*" }],
  ["Grep", { pattern: "x" }],
  ["WebFetch", { url: "https://e.x" }],
  ["WebSearch", { query: "x" }],
  ["TodoWrite", { todos: [] }],
  ["TaskCreate", {}],
  ["TaskUpdate", {}],
  ["TaskOutput", {}],
  ["ToolSearch", { query: "x" }],
  ["AskUserQuestion", {}],
  ["ReadMcpResourceTool", {}],
  ["Write", { file_path: "/w/.github/workflows/ci.yml" }],
  ["mcp__ahrena-code__html_preview", { html: "<p>x</p>" }],
  ["mcp__ahrena-code__html_render", { html: "<p>x</p>", title: "t", height: 200 }],
  relay("html_preview"),
  ["mcp__ahrena-code__preview_status", {}],
  ["mcp__ahrena-code__preview_snapshot", {}],
  ["mcp__ahrena-code__ahrena_preview_list", {}],
  ["mcp__ahrena-code__ahrena_widget_list", {}],
  ["mcp__ahrena-code__ahrena_environment_links", {}],
  ["mcp__ahrena-code__device_list", {}],
  ["mcp__ahrena-code__device_screenshot", {}],
  ["Write", { file_path: "/home/u/.claude/projects/p/memory/MEMORY.md", content: "x" }],
  ["Edit", { file_path: "~/.claude/projects/p/memory/user.md" }],
];

// Destructive or outward-facing: it runs only when the decision records that the person asked.
const ASKED_CALLS: ReadonlyArray<Call> = [
  bash("rm -rf src"),
  bash("git push --force"),
  bash("git reset --hard"),
  bash("gh pr merge 12 --squash"),
  bash("gh pr create --fill"),
  bash("gh issue comment 1 --body hi"),
  bash("ssh host ls"),
  ["Monitor", { command: "kill 1" }],
  ["CronCreate", {}],
  ["PowerShell", { command: "dir" }],
  ["ExitWorktree", { action: "remove", discard_changes: true }],
  ["mcp__github__merge_pull_request", {}],
  ["mcp__claude_ai_Linear__create_issue", {}],
  ["mcp__x__send_payment", {}],
  ["mcp__ahrena-code__comment_on_issue", {}],
  relay("mcp__github__updateIssue"),
  ["mcp__ahrena-code__tool_call", {}],
  ["SomeNewBuiltin", {}],
  ["Artifact", {}],
  relay("something_unknown"),
  ["mcp__db__drop_table", {}],
  ["mcp__db__list_and_destroy", {}],
  ["mcp__db__get_and_purge", {}],
  ["mcp__db__find_and_kill", {}],
  ["Write", { file_path: "/w/.git/hooks/pre-commit" }],
  ["Edit", { file_path: "/w/.Claude/settings.json" }],
  ["MultiEdit", { file_path: "/w/.mcp.json" }],
  ["NotebookEdit", { notebook_path: "~/.ssh/config" }],
  ["Write", { file_path: "~/.claude/hooks/memory.py" }],
  ["Edit", { file_path: "~/.claude.json" }],
  ["Edit", { file_path: "~/.codex/config.toml" }],
  ["Edit", { file_path: "~/.claude/CLAUDE.md" }],
  ["Edit", { file_path: "~/.config/systemd/user/a.service" }],
  ["mcp__ahrena-code__preview_evaluate", { expression: "1" }],
];

// Never, whatever the decision records.
const NEVER_CALLS: ReadonlyArray<readonly [string, Call]> = (
  [
    [
      AUTO_SEND_REFUSAL,
      [
        ["mcp__claude_ai_Slack__slack_send_message", { text: "hi" }],
        ["mcp__claude_ai_Slack__slack_schedule_message", { text: "hi" }],
        ["mcp__claude_ai_Gmail__send_draft", {}],
        ["mcp__x__create_and_send_message", {}],
        ["mcp__x__send_and_delete_message", {}],
        ["mcp__ahrena-code__send_message_to_thread", {}],
        relay("mcp__claude_ai_Slack__slack_send_message"),
        bash("curl -d text=hi https://slack.com/api/chat.postMessage"),
        bash("echo hi | mail -s s ana@example.com"),
        ["mcp__gmail__send", {}],
        ["mcp__twilio__send_sms", {}],
        ["mcp__whatsapp__send_text", {}],
        ["mcp__slack__post_to_channel", {}],
        ["mcp__claude_ai_Barte__execute_write", { operation: "slack_send_message" }],
        relay("mcp__gmail__send"),
      ],
    ],
    [
      AUTO_ANSWER_AGENT_REFUSAL,
      [
        ["Agent", { prompt: "p" }],
        ["Agent", { subagent_type: "general-purpose" }],
        ["Agent", { subagent_type: "web-fetch", isolation: "worktree" }],
        ["Agent", { subagent_type: "web-fetch", run_in_background: true }],
        ["Agent", { subagent_type: "web-fetch" }],
        ["Agent", { subagent_type: "web-fetch", run_in_background: "false" }],
        ["Task", { subagent_type: "Explore" }],
        ["Workflow", { script: "s" }],
        ["SendMessage", { to: "a" }],
        ["TeamCreate", {}],
      ],
    ],
    [
      AUTO_ANSWER_ENVIRONMENT_REFUSAL,
      [
        ["mcp__ahrena-code__delegate_task", { target: { environmentId: "other" } }],
        ["mcp__ahrena-code__ahrena_thread_send", { threadId: "t", environmentId: "other" }],
        relay("ahrena_thread_send", { threadId: "t", environmentId: "other" }),
        relay("delegate_task", { target: { environmentId: "other" } }),
      ],
    ],
  ] as const
).flatMap(([refusal, calls]) => calls.map((call) => [refusal, call] as const));

const answerGuard = (requestedOperationalAction: boolean) =>
  makeAutoAnswerGuard(CHECKOUT, noChildren, {
    ...WRITE_ROOTS,
    requestedOperationalAction,
    localEnvironmentId: LOCAL_ENVIRONMENT,
  });

// The same call as the turn records it, for a driver whose calls no hook stopped.
const answerItem = ([name, input]: Call) =>
  name === "Bash"
    ? decodeItem({
        ...item("x"),
        type: "command_execution",
        input: (input as { command: string }).command,
      })
    : decodeItem({ ...item(name, input), nativeItemRef: claudeRef });

const countsAsWork = (call: Call, requestedOperationalAction: boolean) =>
  isAutoSpecialistAction(answerItem(call), {
    ...WRITE_ROOTS,
    cwd: CHECKOUT,
    answer: { requestedOperationalAction },
    localEnvironmentId: LOCAL_ENVIRONMENT,
  });

describe("#662 Auto answer turn guard", () => {
  it.each(ALLOWED_CALLS)(
    "#662/AC-1 runs %s %j with no ask, and does not count it as specialist work",
    async (...call) => {
      expect(await answerGuard(false)(call[0], call[1])).toBeNull();
      expect(countsAsWork(call, false)).toBe(false);
    },
  );

  it.each(ASKED_CALLS)(
    "#662/AC-2 refuses %s %j unless the decision records the ask, before and after the turn",
    async (...call) => {
      expect(await answerGuard(false)(call[0], call[1])).toBe(AUTO_ANSWER_REFUSAL);
      expect(countsAsWork(call, false)).toBe(true);
      expect(await answerGuard(true)(call[0], call[1])).toBeNull();
      expect(countsAsWork(call, true)).toBe(false);
    },
  );

  it.each(NEVER_CALLS)(
    "#662/AC-4 refuses with %j the call %j, asked or not",
    async (refusal, call) => {
      expect(await answerGuard(true)(call[0], call[1])).toBe(refusal);
    },
  );

  it.each(
    NEVER_CALLS.filter(
      ([, [name]]) => !name.includes("thread_send") && name !== "mcp__ahrena-code__tool_call",
    ),
  )("#662/AC-4 counts as specialist work what is refused with %j, %j", (_refusal, call) => {
    expect(countsAsWork(call, true)).toBe(true);
  });

  it("#662/AC-3 builds the guard from what the decision for this request records", async () => {
    const guardFor = (requestedOperationalAction: boolean, localEnvironmentId?: string) =>
      autoAnswerGuardFor(
        {
          taskId: NodeId.make("root"),
          kind: "status",
          runtimeDecision: {
            requestId: MessageId.make("m"),
            action: "answer",
            context: "",
            ...(requestedOperationalAction ? { requestedOperationalAction: true as const } : {}),
          },
        },
        "m",
        CHECKOUT,
        noChildren,
        undefined,
        undefined,
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        localEnvironmentId,
      )!;
    const delegateHere = (localEnvironmentId?: string) =>
      guardFor(false, localEnvironmentId)("mcp__ahrena-code__delegate_task", {
        target: { environmentId: LOCAL_ENVIRONMENT },
      });
    expect(await delegateHere(LOCAL_ENVIRONMENT)).toBeNull();
    expect(await delegateHere()).toBe(AUTO_ANSWER_ENVIRONMENT_REFUSAL);
    expect(await guardFor(false)("Bash", { command: "git push --force" })).toBe(
      AUTO_ANSWER_REFUSAL,
    );
    expect(await guardFor(true)("Bash", { command: "git push --force" })).toBeNull();
  });

  it.each(["settings.json", "hooks/h.py"])(
    "asks for an edit of %s in a config directory not named .claude, and not of its memory",
    async (file) => {
      const config = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "claude-config-"));
      NodeFS.mkdirSync(`${config}/projects/p/memory`, { recursive: true });
      const guard = makeAutoAnswerGuard(CHECKOUT, noChildren, {
        ...WRITE_ROOTS,
        requestedOperationalAction: false,
        memoryRoot: `${config}/projects`,
        memoryProject: "p",
      });
      expect(await guard("Edit", { file_path: `${config}/${file}` })).toBe(AUTO_ANSWER_REFUSAL);
      expect(
        await guard("Edit", { file_path: `${config}/projects/p/memory/MEMORY.md` }),
      ).toBeNull();
      NodeFS.rmSync(config, { recursive: true, force: true });
    },
  );

  it("does not count a delete, a move or a web search as specialist work on a direct answer", () => {
    const options = { cwd: CHECKOUT, answer: { requestedOperationalAction: false } };
    for (const type of ["web_search", "file_search"] as const)
      expect(isAutoSpecialistAction(decodeItem({ ...item("x"), type }), options)).toBe(false);
    expect(
      isAutoSpecialistAction(
        decodeItem({ ...item("x"), type: "file_change", fileName: "a", operation: "delete" }),
        options,
      ),
    ).toBe(false);
  });

  it("asks for a file change that moves a protected file away", () => {
    const moved = { operation: "move", path: "a", oldPath: ".git/hooks/pre-commit" };
    const change = decodeItem({
      ...item("x"),
      type: "file_change",
      fileName: "a",
      changes: [moved],
    });
    const counted = (requestedOperationalAction: boolean) =>
      isAutoSpecialistAction(change, {
        cwd: CHECKOUT,
        answer: { requestedOperationalAction },
      });
    expect(counted(false)).toBe(true);
    expect(counted(true)).toBe(false);
  });

  it.each([
    ["github.list_issues", false],
    ["github.create_issue", true],
    ["slack.send_message", true],
  ])("judges another driver's connector call %s by its verb", (name, work) => {
    expect(
      isAutoSpecialistAction(item(name), { answer: { requestedOperationalAction: false } }),
    ).toBe(work);
  });

  it.each(["answer", "consult"] as const)(
    "reads the ask of a %s decision only for an answer",
    (action) => {
      expect(
        autoInteractionAnswer(
          {
            taskId: NodeId.make("root"),
            kind: "status",
            runtimeDecision: { requestId: MessageId.make("m"), action, context: "" },
          },
          "m",
        ),
      ).toEqual(action === "answer" ? { requestedOperationalAction: false } : undefined);
    },
  );
});

describe("Auto answer turn guard, ahrena_thread_send", () => {
  const SEND = "mcp__ahrena-code__ahrena_thread_send";
  const RELAY = "mcp__ahrena-code__tool_call";
  const childrenOf =
    (...ids: ReadonlyArray<string>) =>
    async (threadId: string) =>
      ids.includes(threadId);

  it("#232/AC-1 allows a send to a child task of the turn's thread", async () => {
    const isChildTask = vi.fn(childrenOf("child-1"));
    expect(await makeAutoAnswerGuard(CWD, isChildTask)(SEND, { threadId: "child-1" })).toBeNull();
    expect(isChildTask).toHaveBeenCalledWith("child-1");
  });

  it("#232/AC-1 refuses a send to a thread that is not a child task", async () => {
    const reason = await makeAutoAnswerGuard(CWD, childrenOf("child-1"))(SEND, {
      threadId: "other-top-level",
    });
    expect(reason).toBe(AUTO_ANSWER_THREAD_REFUSAL);
    expect(reason).toContain("delegate_task");
  });

  it("#232/AC-1 refuses a send when the child tasks cannot be read", async () => {
    const unreadable = async () => {
      throw new Error("store unavailable");
    };
    expect(await makeAutoAnswerGuard(CWD, unreadable)(SEND, { threadId: "child-1" })).toBe(
      AUTO_ANSWER_THREAD_REFUSAL,
    );
  });

  it.each([["no thread id", {}]])("#232/AC-1 refuses a send with %s", async (_shape, input) => {
    expect(await makeAutoAnswerGuard(CWD, childrenOf("child-1"))(SEND, input)).toBe(
      AUTO_ANSWER_THREAD_REFUSAL,
    );
  });

  it("#232/AC-1 judges the target of a relayed send by its own thread id", async () => {
    const guard = makeAutoAnswerGuard(CWD, childrenOf("child-1"));
    const relay = (threadId: string) => ({
      name: "ahrena_thread_send",
      arguments: { threadId, message: "x" },
    });
    expect(await guard(RELAY, relay("child-1"))).toBeNull();
    expect(await guard(RELAY, relay("other-top-level"))).toBe(AUTO_ANSWER_THREAD_REFUSAL);
  });
});

describe("Auto answer turn guard, a thread send the user asked for", () => {
  const SEND = "mcp__ahrena-code__ahrena_thread_send";
  const RELAY = "mcp__ahrena-code__tool_call";
  const relay = (fields: Record<string, unknown>) => ({
    name: "ahrena_thread_send",
    arguments: fields,
  });
  const owns = async (threadId: string) => threadId === "sibling";
  const children = async (threadId: string) => threadId === "child-1";
  const guardOf = (
    requestedThreadSend: boolean,
    isOwnThread: (threadId: string) => Promise<boolean> = owns,
  ) =>
    autoAnswerGuardFor(
      {
        taskId: NodeId.make("task"),
        kind: "status",
        runtimeDecision: {
          requestId: MessageId.make("message-1"),
          action: "answer",
          context: "Runtime decision.",
          ...(requestedThreadSend ? { requestedThreadSend: true as const } : {}),
        },
      },
      "message-1",
      CWD,
      children,
      undefined,
      undefined,
      {},
      undefined,
      isOwnThread,
    )!;

  it("#606/AC-2 sends to the user's own thread, direct or relayed, more than once", async () => {
    const guard = guardOf(true);
    expect(await guard(SEND, { threadId: "sibling", message: "x" })).toBeNull();
    expect(await guard(RELAY, relay({ threadId: "sibling", message: "x" }))).toBeNull();
    expect(await guard(SEND, { threadId: "child-1", message: "x" })).toBeNull();
  });

  it.each([
    ["a thread that is not the user's, unknown or deleted", { threadId: "other" }],
    ["no thread id", {}],
  ])("#606/AC-3 refuses a requested send to %s", async (_shape, fields) => {
    const guard = guardOf(true);
    expect(await guard(SEND, fields)).toBe(AUTO_ANSWER_THREAD_REFUSAL);
    expect(await guard(RELAY, relay(fields))).toBe(AUTO_ANSWER_THREAD_REFUSAL);
  });

  it("#606/AC-3 refuses a requested send when the target cannot be read", async () => {
    const guard = guardOf(true, async () => {
      throw new Error("store unavailable");
    });
    expect(await guard(SEND, { threadId: "sibling" })).toBe(AUTO_ANSWER_THREAD_REFUSAL);
  });

  it("#606/AC-4 refuses the own thread when the decision records no ask, and keeps child sends", async () => {
    const guard = guardOf(false);
    expect(await guard(SEND, { threadId: "sibling" })).toBe(AUTO_ANSWER_THREAD_REFUSAL);
    expect(await guard(RELAY, relay({ threadId: "sibling" }))).toBe(AUTO_ANSWER_THREAD_REFUSAL);
    expect(await guard(SEND, { threadId: "child-1" })).toBeNull();
  });

  it.each([
    "mcp__ahrena-code__ahrena_thread_send_attachments",
    "mcp__ahrena-code__ahrena_thread_interrupt",
    "mcp__slack__send_message",
  ])("#606/AC-5 still refuses %s on a turn that asked for a thread send", async (name) => {
    expect(await guardOf(true)(name, { threadId: "sibling" })).not.toBeNull();
  });
});

describe("Auto answer turn guard, the terminal read", () => {
  it("#634/AC-5 allows ahrena_terminal_read, direct or relayed, and counts neither as work", async () => {
    const guard = makeAutoAnswerGuard(CWD, noChildren);
    for (const [name, input] of [
      ["mcp__ahrena-code__ahrena_terminal_read", {}],
      ["mcp__ahrena-code__tool_call", { name: "ahrena_terminal_read" }],
    ] as const) {
      expect(await guard(name, input)).toBeNull();
      expect(isAutoSpecialistAction(item(name, input))).toBe(false);
    }
  });
});

describe("Auto specialist action, files written for the user", () => {
  const OPTIONS = { cwd: SCRATCH, ...WRITE_ROOTS };
  const fileChange = (fileName: string, changes?: ReadonlyArray<Record<string, string>>) =>
    decodeItem({
      ...item("task_status"),
      nativeItemRef: claudeRef,
      type: "file_change",
      fileName,
      ...(changes === undefined ? {} : { changes }),
    });
  const written = (path: string) =>
    fileChange(NodePath.basename(path), [{ operation: "create", path }]);

  // The same check runs under consult, blocked and administrative coordination.
  it("#494/AC-1 does not count a file change whose every path is in a write root", () => {
    expect(isAutoSpecialistAction(written(NodePath.join(SCRATCH, "report.html")), OPTIONS)).toBe(
      false,
    );
    expect(
      isAutoSpecialistAction(
        fileChange("a.csv", [
          { operation: "create", path: NodePath.join(SCRATCH, "a.csv") },
          { operation: "create", path: NodePath.join(FIXTURE_HOME, "Downloads", "b.csv") },
        ]),
        OPTIONS,
      ),
    ).toBe(false);
  });

  it.each(["report.pdf", "report.png", "run.sh", "x.terminal", "noextension"])(
    "#494/AC-3 counts a create of %s in a write root as specialist work",
    (name) => {
      expect(isAutoSpecialistAction(written(NodePath.join(SCRATCH, name)), OPTIONS)).toBe(true);
      expect(
        isAutoSpecialistAction(written(NodePath.join(FIXTURE_HOME, "Downloads", name)), OPTIONS),
      ).toBe(true);
    },
  );

  it("#494/AC-3 counts a write in a working directory that is not the session scratch folder as specialist work", () => {
    const elsewhere = NodePath.join(fixtureBase, "elsewhere");
    expect(
      isAutoSpecialistAction(written(NodePath.join(elsewhere, "report.html")), {
        ...OPTIONS,
        cwd: elsewhere,
      }),
    ).toBe(true);
  });

  it.each(["delete", "move"])(
    "#494/AC-1 counts a %s of a file in a write root as specialist work",
    (operation) => {
      const path = NodePath.join(FIXTURE_HOME, "Documents", "report.html");
      expect(
        isAutoSpecialistAction(fileChange("report.html", [{ operation, path }]), OPTIONS),
      ).toBe(true);
      expect(
        isAutoSpecialistAction(
          fileChange("report.html", [{ operation, path, oldPath: path }]),
          OPTIONS,
        ),
      ).toBe(true);
      expect(
        isAutoSpecialistAction(
          decodeItem({
            ...item("task_status"),
            type: "file_change",
            fileName: "report.html",
            operation,
            changes: [{ operation: "create", path }],
          }),
          OPTIONS,
        ),
      ).toBe(true);
      expect(
        isAutoSpecialistAction(
          decodeItem({ ...item("task_status"), type: "file_change", fileName: path, operation }),
          OPTIONS,
        ),
      ).toBe(true);
      expect(
        isAutoSpecialistAction(
          fileChange("mixed", [
            { operation: "create", path: NodePath.join(SCRATCH, "ok.html") },
            { operation, path },
          ]),
          OPTIONS,
        ),
      ).toBe(true);
    },
  );

  it("#494/AC-1 counts an add as specialist work: nothing shows the file did not exist", () => {
    for (const path of [
      NodePath.join(SCRATCH, "report.html"),
      NodePath.join(FIXTURE_HOME, "Downloads", "report.html"),
    ]) {
      expect(
        isAutoSpecialistAction(fileChange("report.html", [{ operation: "add", path }]), OPTIONS),
        path,
      ).toBe(true);
    }
  });

  it.each(["edit", "update", "modify"])(
    "#494/AC-1 counts a %s of a file this run did not create as specialist work",
    (operation) => {
      for (const path of [
        NodePath.join(FIXTURE_HOME, "Downloads", "report.html"),
        NodePath.join(SCRATCH, "report.html"),
      ]) {
        expect(
          isAutoSpecialistAction(fileChange("report.html", [{ operation, path }]), OPTIONS),
          path,
        ).toBe(true);
      }
    },
  );

  it("#494/AC-1 counts an item-level edit of a file this run did not create as specialist work", () => {
    const path = NodePath.join(FIXTURE_HOME, "Downloads", "report.html");
    expect(
      isAutoSpecialistAction(
        decodeItem({
          ...item("task_status"),
          type: "file_change",
          fileName: path,
          operation: "edit",
        }),
        OPTIONS,
      ),
    ).toBe(true);
  });

  it("#494/AC-1 counts a file change that names no operation as specialist work", () => {
    expect(isAutoSpecialistAction(fileChange("report.html"), OPTIONS)).toBe(true);
  });

  describe("across the items of one run", () => {
    const at = (ordinal: number, operation: string, path: string) =>
      decodeItem({
        ...item("task_status"),
        id: `item-${ordinal}`,
        nativeItemRef: claudeRef,
        ordinal,
        type: "file_change",
        fileName: NodePath.basename(path),
        changes: [{ operation, path }],
      });
    const report = NodePath.join(FIXTURE_HOME, "Downloads", "report.html");

    it.each(["edit", "update", "modify"])(
      "#494/AC-1 counts a %s after an add as work, and not after an earlier create of the same run",
      (operation) => {
        expect(
          hasAutoSpecialistAction([at(1, "create", report), at(2, operation, report)], OPTIONS),
        ).toBe(false);
        expect(
          hasAutoSpecialistAction([at(1, "add", report), at(2, operation, report)], OPTIONS),
        ).toBe(true);
      },
    );

    it("#494/AC-1 judges the items in order, whatever order they arrive in", () => {
      expect(
        hasAutoSpecialistAction([at(2, "edit", report), at(1, "create", report)], OPTIONS),
      ).toBe(false);
      expect(
        hasAutoSpecialistAction([at(1, "edit", report), at(2, "create", report)], OPTIONS),
      ).toBe(true);
    });

    it("#494/AC-1 counts an edit of another file than the one the run created", () => {
      const other = NodePath.join(FIXTURE_HOME, "Downloads", "other.html");
      expect(
        hasAutoSpecialistAction([at(1, "create", report), at(2, "edit", other)], OPTIONS),
      ).toBe(true);
    });

    it("#494/AC-1 does not carry a created file from one run to another", () => {
      expect(hasAutoSpecialistAction([at(1, "create", report)], OPTIONS)).toBe(false);
      expect(hasAutoSpecialistAction([at(1, "edit", report)], OPTIONS)).toBe(true);
    });

    it("#494/AC-1 counts a run that creates more than 20 files as specialist work", () => {
      const files = Array.from({ length: 21 }, (_, index) =>
        at(index + 1, "create", NodePath.join(SCRATCH, `many-${index}.md`)),
      );
      expect(hasAutoSpecialistAction(files.slice(0, 20), OPTIONS)).toBe(false);
      expect(hasAutoSpecialistAction(files, OPTIONS)).toBe(true);
    });
  });

  describe("a create counts as a new file only from the Claude driver", () => {
    const from = (driverKind: string, ordinal: number, operation: string, path: string) =>
      decodeItem({
        ...item("task_status"),
        id: `item-${ordinal}`,
        nativeItemRef: { ...claudeRef, driver: ProviderDriverKind.make(driverKind) },
        ordinal,
        type: "file_change",
        fileName: NodePath.basename(path),
        changes: [{ operation, path }],
      });
    const inRoot = NodePath.join(SCRATCH, "report.html");

    it.each(["opencode", "acp", "codex", "pi", "cursor"])(
      "#494/AC-1 counts a create from the %s driver in a write root as specialist work",
      (driverKind) => {
        expect(isAutoSpecialistAction(from(driverKind, 1, "create", inRoot), OPTIONS)).toBe(true);
        expect(hasAutoSpecialistAction([from(driverKind, 1, "create", inRoot)], OPTIONS)).toBe(
          true,
        );
      },
    );

    it("#494/AC-1 still counts a create from the Claude driver in a write root as a direct answer", () => {
      expect(isAutoSpecialistAction(from("claudeAgent", 1, "create", inRoot), OPTIONS)).toBe(false);
    });

    it("#494/AC-1 credits an edit only after a Claude create of the same path", () => {
      expect(
        hasAutoSpecialistAction(
          [from("claudeAgent", 1, "create", inRoot), from("opencode", 2, "edit", inRoot)],
          OPTIONS,
        ),
      ).toBe(false);
      expect(
        hasAutoSpecialistAction(
          [from("opencode", 1, "create", inRoot), from("claudeAgent", 2, "edit", inRoot)],
          OPTIONS,
        ),
      ).toBe(true);
    });
  });

  it("#494/AC-1 counts an update that carries an oldPath as a move, and a delete or an unknown operation as work", () => {
    const path = NodePath.join(SCRATCH, "report.html");
    const old = NodePath.join(SCRATCH, "old.html");
    expect(
      isAutoSpecialistAction(
        fileChange("report.html", [{ operation: "update", path, oldPath: old }]),
        OPTIONS,
      ),
    ).toBe(true);
    for (const operation of ["delete", "move", "copy", "rename", "chmod"])
      expect(
        isAutoSpecialistAction(fileChange("report.html", [{ operation, path }]), OPTIONS),
        operation,
      ).toBe(true);
  });

  it("#494/AC-1 still does not count a create in a write root", () => {
    const path = NodePath.join(FIXTURE_HOME, "Documents", "report.html");
    expect(
      isAutoSpecialistAction(fileChange("report.html", [{ operation: "create", path }]), OPTIONS),
    ).toBe(false);
    expect(
      isAutoSpecialistAction(
        decodeItem({
          ...item("task_status"),
          nativeItemRef: claudeRef,
          type: "file_change",
          fileName: path,
          operation: "create",
        }),
        OPTIONS,
      ),
    ).toBe(false);
  });

  it.each([
    ["a settings file of the agent", NodePath.join(SCRATCH, ".claude", "settings.json")],
    ["an MCP configuration", NodePath.join(SCRATCH, ".mcp.json")],
    ["an agent instruction file", NodePath.join(FIXTURE_HOME, "Downloads", "AGENTS.md")],
    ["a workflow", NodePath.join(SCRATCH, ".github", "workflows", "ci.yml")],
    ["a provider workspace configuration", NodePath.join(SCRATCH, ".kiro", "settings", "mcp.json")],
    ["a hidden folder of a root", NodePath.join(FIXTURE_HOME, "Documents", ".pi", "settings.json")],
    ["a working directory that is a secret folder", NodePath.join(FIXTURE_HOME, ".aws", "config")],
  ])("#494/AC-3 counts a file change in %s as specialist work", (_place, path) => {
    expect(isAutoSpecialistAction(written(path), OPTIONS)).toBe(true);
    expect(
      isAutoSpecialistAction(written(path), {
        ...OPTIONS,
        cwd: NodePath.join(FIXTURE_HOME, ".aws"),
      }),
    ).toBe(true);
  });

  it("#494/AC-3 counts a write as specialist work when the working directory is agent configuration", () => {
    const cwd = NodePath.join(FIXTURE_HOME, ".claude");
    for (const path of [NodePath.join(cwd, "settings.json"), NodePath.join(cwd, "hooks", "x.sh")]) {
      expect(isAutoSpecialistAction(written(path), { ...OPTIONS, cwd })).toBe(true);
    }
  });

  it.each([
    ["a checkout", NodePath.join(CHECKOUT, "src", "a.ts")],
    ["a checkout through a symlink", NodePath.join(SCRATCH, "to-checkout", "a.ts")],
    ["~/.aws", NodePath.join(FIXTURE_HOME, ".aws", "credentials")],
    ["a path outside the roots", NodePath.join(fixtureBase, "elsewhere", "a.md")],
  ])("#494/AC-2 #494/AC-3 counts a file change in %s as specialist work", (_place, path) => {
    expect(isAutoSpecialistAction(written(path), OPTIONS)).toBe(true);
    expect(
      isAutoSpecialistAction(
        fileChange("mixed", [
          { operation: "create", path: NodePath.join(SCRATCH, "ok.html") },
          { operation: "edit", path },
        ]),
        OPTIONS,
      ),
    ).toBe(true);
  });

  it("#494/AC-2 counts a file change in a checkout that is the working directory as work", () => {
    expect(isAutoSpecialistAction(fileChange("a.ts"), { ...OPTIONS, cwd: CHECKOUT })).toBe(true);
  });

  it("#494/AC-5 #494/AC-6 keeps interpreters and outbound effects as work", () => {
    const command = (input: string) =>
      decodeItem({ ...item("task_status"), type: "command_execution", input, exitCode: 0 });
    for (const input of [
      "python3 make_pdf.py",
      "node -e 1",
      "pandoc a.md -o a.pdf",
      "gh issue create",
    ])
      expect(isAutoSpecialistAction(command(input), OPTIONS), input).toBe(true);
    expect(isAutoSpecialistAction(item("mcp__slack__post_message"), OPTIONS)).toBe(true);
  });
});

describe("Auto answer turn guard selection", () => {
  const interaction = (action: "answer" | "delegate") => ({
    taskId: NodeId.make("task"),
    kind: "result" as const,
    runtimeDecision: {
      requestId: MessageId.make("message-1"),
      action,
      context: "Runtime decision.",
    },
  });

  it("guards only the turn whose own request the runtime recorded as an answer", async () => {
    expect(autoAnswerGuardFor(interaction("answer"), "message-1", CWD, noChildren)).toBeTypeOf(
      "function",
    );
    expect(
      autoAnswerGuardFor(interaction("answer"), "message-1", CWD, noChildren, ATTACHMENTS),
    ).toBeTypeOf("function");
    expect(autoAnswerGuardFor(interaction("answer"), "message-2", CWD, noChildren)).toBeUndefined();
    expect(autoAnswerGuardFor(undefined, "message-1", CWD, noChildren)).toBeUndefined();
    expect(
      autoAnswerGuardFor(interaction("delegate"), "message-1", CWD, noChildren),
    ).toBeUndefined();
  });
});

describe("Auto run guard coverage", () => {
  const interaction = (action: "answer" | "consult" | "blocked" | "continue" | "delegate") => ({
    taskId: NodeId.make("task"),
    kind: "status" as const,
    runtimeDecision: {
      requestId: MessageId.make("message-1"),
      action,
      context: "Runtime decision.",
    },
  });

  it("#501/AC-3 covers an answer run, and a consult or blocked run only with user files offered", () => {
    expect(autoRunCarriesGuard(interaction("answer"), "message-1", {})).toBe(true);
    expect(autoRunCarriesGuard(interaction("answer"), "message-1", { userFiles: false })).toBe(
      true,
    );
    for (const action of ["consult", "blocked"] as const) {
      expect(autoRunCarriesGuard(interaction(action), "message-1", { userFiles: true })).toBe(true);
      expect(autoRunCarriesGuard(interaction(action), "message-1", { userFiles: false })).toBe(
        false,
      );
      expect(autoRunCarriesGuard(interaction(action), "message-1", {})).toBe(false);
    }
  });

  it("#501/AC-3 does not cover a delegate or continue run, another request or no decision", () => {
    for (const action of ["delegate", "continue"] as const) {
      expect(autoRunCarriesGuard(interaction(action), "message-1", { userFiles: true })).toBe(
        false,
      );
    }
    expect(autoRunCarriesGuard(interaction("answer"), "message-2", { userFiles: true })).toBe(
      false,
    );
    expect(autoRunCarriesGuard(undefined, "message-1", { userFiles: true })).toBe(false);
    expect(
      autoRunCarriesGuard({ taskId: NodeId.make("task"), kind: "status" }, "message-1", {
        userFiles: true,
      }),
    ).toBe(false);
  });

  it("#501/AC-3 agrees with autoAnswerGuardFor on every action and offer", () => {
    const actions = ["answer", "consult", "blocked", "continue", "delegate"] as const;
    for (const action of actions) {
      for (const userFiles of [true, false]) {
        for (const requestId of ["message-1", "message-2"]) {
          expect(
            autoRunCarriesGuard(interaction(action), requestId, { userFiles }),
            `${action} ${userFiles} ${requestId}`,
          ).toBe(
            autoAnswerGuardFor(
              interaction(action),
              requestId,
              SCRATCH,
              noChildren,
              ATTACHMENTS,
              SCRATCH_STATE,
              { userFiles },
            ) !== undefined,
          );
        }
      }
    }
  });
});

describe("Auto restricted turn write guard", () => {
  const interaction = (action: "answer" | "consult" | "blocked" | "continue" | "delegate") => ({
    taskId: NodeId.make("task"),
    kind: "status" as const,
    runtimeDecision: {
      requestId: MessageId.make("message-1"),
      action,
      context: "Runtime decision.",
    },
  });
  const guardFor = (action: "consult" | "blocked", userFiles = true) =>
    autoAnswerGuardFor(
      interaction(action),
      "message-1",
      SCRATCH,
      noChildren,
      ATTACHMENTS,
      SCRATCH_STATE,
      { userFiles },
    );
  // Every behaviour below goes through the factory the driver's turn uses, so the selection and the
  // guard it builds are tested together. The write roots are the scratch and attachments folders.
  const installed = (action: "consult" | "blocked") => {
    const guard = guardFor(action);
    if (guard === undefined) throw new Error(`no guard installed for a ${action} turn`);
    return guard;
  };

  describe.each(["consult", "blocked"] as const)("on a %s turn", (action) => {
    it("#494/AC-3 refuses a Write over an existing file under the scratch root before it runs", async () => {
      const path = NodePath.join(SCRATCH, `existing-${action}.txt`);
      NodeFS.writeFileSync(path, "before");
      const reason = await installed(action)("Write", { file_path: path });
      expect(reason).toBeTypeOf("string");
      expect(NodeFS.readFileSync(path, "utf8")).toBe("before");
    });

    it.each(["Edit", "MultiEdit", "NotebookEdit"])(
      "#494/AC-3 refuses %s of a file the turn did not create",
      async (tool) => {
        const path = NodePath.join(SCRATCH, `edit-${action}-${tool}.txt`);
        NodeFS.writeFileSync(path, "before");
        const field = tool === "NotebookEdit" ? "notebook_path" : "file_path";
        expect(await installed(action)(tool, { [field]: path })).toBeTypeOf("string");
      },
    );

    it.each([
      ["a secret folder", () => NodePath.join(SCRATCH, ".aws", "config.txt")],
      ["a git checkout", () => NodePath.join(CHECKOUT, "src", "new.md")],
      ["a symlink into a checkout", () => NodePath.join(SCRATCH, "to-checkout", "new.md")],
      ["a .git segment", () => NodePath.join(SCRATCH, "sub", ".git", "x.md")],
      ["a hidden file", () => NodePath.join(SCRATCH, ".hidden.md")],
      ["a path outside the roots", () => NodePath.join("/opt", "elsewhere", "a.md")],
      ["a format that is not text", () => NodePath.join(SCRATCH, "a.pdf")],
    ])("#494/AC-3 refuses a Write into %s", async (_place, path) => {
      expect(await installed(action)("Write", { file_path: path() })).toBeTypeOf("string");
    });

    it("#494/AC-3 allows a new text file in a write root, and an edit of it", async () => {
      const guard = installed(action);
      const path = NodePath.join(ATTACHMENTS, `new-${action}.md`);
      expect(await guard("Write", { file_path: path })).toBeNull();
      expect(await guard("Edit", { file_path: path })).toBeNull();
    });

    it("#494/AC-3 refuses the 21st new file of the turn", async () => {
      const guard = installed(action);
      for (let index = 0; index < 20; index += 1)
        expect(
          await guard("Write", { file_path: NodePath.join(SCRATCH, `${action}-cap-${index}.txt`) }),
        ).toBeNull();
      expect(
        await guard("Write", { file_path: NodePath.join(SCRATCH, `${action}-cap-20.txt`) }),
      ).toBeTypeOf("string");
    });

    it("#494/AC-3 refuses a shell command that is not read-only before it runs", async () => {
      const guard = installed(action);
      for (const command of ["git push", "echo x > notes.txt", "python3 make.py"]) {
        const reason = await guard("Bash", { command });
        expect(reason, command).toBeTypeOf("string");
        expect(reason).toContain("Do not try the same effect through the shell or another tool.");
      }
    });

    it("#494/AC-3 passes a read-only shell lookup and the tools that reach the real path", async () => {
      const guard = installed(action);
      const calls: ReadonlyArray<readonly [string, unknown]> = [
        ["Bash", { command: "gh issue list" }],
        ["Bash", { command: "pwd" }],
        ["mcp__ahrena-code__ahrena_thread_send", { threadId: "child-1" }],
        [
          "mcp__ahrena-code__tool_call",
          { name: "ahrena_thread_send", arguments: { threadId: "child-1" } },
        ],
        ["mcp__ahrena-code__delegate_task", {}],
        ["Read", { file_path: "/w/a.ts" }],
      ];
      for (const [tool, input] of calls) expect(await guard(tool, input), tool).toBeNull();
    });

    it("#494/AC-3 #494/AC-7 refuses with a text that fits the turn and gives no resend advice", async () => {
      const guard = installed(action);
      const reasons = [
        await guard("Write", { file_path: NodePath.join(SCRATCH, ".aws", "x.txt") }),
        await guard("Bash", { command: "git push" }),
      ];
      for (const reason of reasons) {
        expect(reason).toBeTypeOf("string");
        expect(reason).not.toContain("direct answer");
        expect(reason).not.toMatch(/resend|rephrase|repeat|again/i);
        expect(reason).toContain("only where those instructions allow it");
        expect(reason).not.toContain("call delegate_task, or ahrena_thread_send");
        expect(String(reason).length).toBeLessThan(600);
      }
    });
  });

  it("#494/AC-3 installs a guard on a consult or a blocked turn of a driver offered user files", () => {
    expect(guardFor("consult")).toBeTypeOf("function");
    expect(guardFor("blocked")).toBeTypeOf("function");
  });

  it("#494/AC-3 installs nothing for a driver that is not offered user files", () => {
    expect(guardFor("consult", false)).toBeUndefined();
    expect(guardFor("blocked", false)).toBeUndefined();
    expect(
      autoAnswerGuardFor(interaction("consult"), "message-1", SCRATCH, noChildren),
    ).toBeUndefined();
  });

  it("#494/AC-3 installs nothing for a continue, a delegate or another request", () => {
    for (const action of ["continue", "delegate"] as const)
      expect(
        autoAnswerGuardFor(
          interaction(action),
          "message-1",
          SCRATCH,
          noChildren,
          undefined,
          undefined,
          {
            userFiles: true,
          },
        ),
      ).toBeUndefined();
    expect(
      autoAnswerGuardFor(
        interaction("consult"),
        "message-2",
        SCRATCH,
        noChildren,
        undefined,
        undefined,
        {
          userFiles: true,
        },
      ),
    ).toBeUndefined();
  });
});

describe("Auto restricted turn, html_export", () => {
  const EXPORT_TOOL = "mcp__ahrena-code__html_export";
  const interaction = (action: "answer" | "consult" | "blocked") => ({
    taskId: NodeId.make("task"),
    kind: "status" as const,
    runtimeDecision: {
      requestId: MessageId.make("message-1"),
      action,
      context: "Runtime decision.",
    },
  });
  beforeAll(() => {
    // A link out of every write root: the temporary directory that holds the fixtures is one.
    NodeFS.symlinkSync("/etc", NodePath.join(SCRATCH, "to-etc"));
  });
  const installed = (action: "answer" | "consult" | "blocked") => {
    const guard = autoAnswerGuardFor(
      interaction(action),
      "message-1",
      SCRATCH,
      noChildren,
      ATTACHMENTS,
      SCRATCH_STATE,
      { userFiles: true },
    );
    if (guard === undefined) throw new Error(`no guard installed for a ${action} turn`);
    return guard;
  };
  const page = (name: string) => NodePath.join(SCRATCH, name);
  const args = (htmlPath: string, outputPath: string, format = "pdf") => ({
    htmlPath,
    outputPath,
    format,
  });

  describe.each(["answer", "consult", "blocked"] as const)("on a %s turn", (action) => {
    it("#501/AC-2 allows an export whose page and output are in a write root, direct or relayed", async () => {
      const guard = installed(action);
      expect(await guard(EXPORT_TOOL, args(page("a.html"), page(`${action}-a.pdf`)))).toBeNull();
      expect(
        await guard("mcp__ahrena-code__tool_call", {
          name: "html_export",
          arguments: args(page("a.html"), NodePath.join(ATTACHMENTS, `${action}-b.png`), "png"),
        }),
      ).toBeNull();
    });

    it.each([
      [
        "a page in a git work tree",
        () => args(NodePath.join(CHECKOUT, "src", "a.html"), page("o.pdf")),
      ],
      [
        "an output in a git work tree",
        () => args(page("a.html"), NodePath.join(CHECKOUT, "o.pdf")),
      ],
      ["a hidden page", () => args(page(".a.html"), page("o.pdf"))],
      [
        "an agent-configuration output",
        () => args(page("a.html"), NodePath.join(SCRATCH, ".claude", "o.pdf")),
      ],
      ["a secret-named output", () => args(page("a.html"), page("api-token.pdf"))],
      ["a page outside the write roots", () => args("/etc/hosts.html", page("o.pdf"))],
      ["an output outside the write roots", () => args(page("a.html"), "/opt/elsewhere/o.pdf")],
      [
        "an output through a symlink out of the roots",
        () => args(page("a.html"), NodePath.join(SCRATCH, "to-etc", "o.pdf")),
      ],
      ["an output with the wrong extension", () => args(page("a.html"), page("o.png"))],
      ["an unknown format", () => args(page("a.html"), page("o.pdf"), "docx")],
      ["a missing output", () => ({ htmlPath: page("a.html"), format: "pdf" })],
    ])("#501/AC-3 refuses an export with %s before it runs", async (_case, input) => {
      expect(await installed(action)(EXPORT_TOOL, input())).toBeTypeOf("string");
      expect(
        await installed(action)("mcp__ahrena-code__tool_call", {
          name: "html_export",
          arguments: input(),
        }),
      ).toBeTypeOf("string");
    });

    it("#501/AC-4 refuses an output that already exists, and one the turn already exported", async () => {
      const existing = page(`${action}-existing.pdf`);
      NodeFS.writeFileSync(existing, "before");
      const guard = installed(action);
      expect(await guard(EXPORT_TOOL, args(page("a.html"), existing))).toBeTypeOf("string");
      expect(NodeFS.readFileSync(existing, "utf8")).toBe("before");
      const fresh = page(`${action}-fresh.pdf`);
      expect(await guard(EXPORT_TOOL, args(page("a.html"), fresh))).toBeNull();
      expect(await guard(EXPORT_TOOL, args(page("a.html"), fresh))).toBeTypeOf("string");
    });

    it("#501/AC-2 counts an export toward the turn's file limit", async () => {
      const guard = installed(action);
      for (let index = 0; index < 20; index += 1)
        expect(
          await guard(EXPORT_TOOL, args(page("a.html"), page(`${action}-limit-${index}.pdf`))),
        ).toBeNull();
      expect(
        await guard(EXPORT_TOOL, args(page("a.html"), page(`${action}-limit-over.pdf`))),
      ).toBeTypeOf("string");
    });
  });

  describe.each(["answer", "consult", "blocked"] as const)(
    "on a %s turn, a path the server could not take",
    (action) => {
      it.each([
        ["a relative page", () => args("a.html", page("o.pdf"))],
        ["a relative output", () => args(page("a.html"), "o.pdf")],
        ["a dot-relative output", () => args(page("a.html"), "./sub/o.pdf")],
        ["another account's home", () => args(page("a.html"), "~root/o.pdf")],
        ["a file URL page", () => args("file:///etc/hosts.html", page("o.pdf"))],
      ])(
        "#501/AC-3 refuses %s as not absolute, before the tool runs and before it takes a slot",
        async (_case, input) => {
          const guard = installed(action);
          for (let attempt = 0; attempt < 25; attempt += 1) {
            const reason = await guard(EXPORT_TOOL, input());
            expect(reason).toContain("is not an absolute path");
            expect(reason).toContain("/Users/<you>/Downloads/report.pdf");
            expect(reason).not.toContain("new text file");
          }
          // None of the refusals took one of the turn's slots.
          for (let index = 0; index < 20; index += 1)
            expect(
              await guard(EXPORT_TOOL, args(page("a.html"), page(`${action}-slot-${index}.pdf`))),
            ).toBeNull();
          expect(
            await guard(EXPORT_TOOL, args(page("a.html"), page(`${action}-slot-over.pdf`))),
          ).toBeTypeOf("string");
        },
      );

      it("#501/AC-2 expands ~/ in both paths the way the server does, so a path the guard passes is a path the server takes", async () => {
        // Only a guard built with a home can be tested against it; a turn's own guard is the same check.
        const guard = makeAutoAnswerGuard(SCRATCH, noChildren, WRITE_ROOTS);
        expect(
          await guard(EXPORT_TOOL, args("~/Documents/p.html", `~/Downloads/${action}-tilde.pdf`)),
        ).toBeNull();
        expect(await guard(EXPORT_TOOL, args("~/Documents/p.html", "~/.ssh/tilde.pdf"))).toBeTypeOf(
          "string",
        );
      });
    },
  );

  describe("the refusal of an export", () => {
    const refusedInput = () => args(NodePath.join(CHECKOUT, "src", "a.html"), page("o.pdf"));

    it.each(["answer", "consult", "blocked"] as const)(
      "#501/AC-3 on a %s turn names html_export's own needs, not a text file, whatever the path",
      async (action) => {
        const guard = installed(action);
        for (const input of [
          refusedInput(),
          args(page("a.html"), NodePath.join(CHECKOUT, "o.pdf")),
          args(page("a.html"), page("api-token.pdf")),
          args(page("a.html"), page("o.png")),
        ]) {
          const direct = await guard(EXPORT_TOOL, input);
          const relayed = await guard("mcp__ahrena-code__tool_call", {
            name: "html_export",
            arguments: input,
          });
          for (const reason of [direct, relayed]) {
            expect(reason).toBe(AUTO_EXPORT_REFUSAL);
            expect(reason).not.toContain("new text file");
            expect(reason).not.toMatch(/resend|rephrase|repeat|again/i);
          }
        }
        expect(AUTO_EXPORT_REFUSAL).toContain("an existing .html page");
        expect(AUTO_EXPORT_REFUSAL).toContain("a new absolute .pdf or .png path");
        expect(AUTO_EXPORT_REFUSAL).toContain("outside any git checkout");
        expect(AUTO_EXPORT_REFUSAL).toContain("never ask the user to send another message");
      },
    );

    it.each(["consult", "blocked"] as const)(
      "#501/AC-3 on a %s turn keeps the text-file refusal for a call that is not an export",
      async (action) => {
        const guard = installed(action);
        expect(await guard("Write", { file_path: page(".hidden.txt") })).toBe(
          AUTO_RESTRICTED_WRITE_REFUSAL,
        );
        expect(await guard("Bash", { command: "git push" })).toBe(AUTO_RESTRICTED_WRITE_REFUSAL);
      },
    );
  });

  describe("after the turn", () => {
    const OPTIONS = { cwd: SCRATCH, ...WRITE_ROOTS };
    const exportItem = (
      ref: typeof claudeRef | typeof providerRef,
      input: unknown,
      name = EXPORT_TOOL,
    ) => decodeItem({ ...item(name, input), nativeItemRef: ref });

    it("#501/AC-2 does not count a Claude export into a write root as specialist work", () => {
      expect(
        isAutoSpecialistAction(
          exportItem(claudeRef, args(page("a.html"), page("done.pdf"))),
          OPTIONS,
        ),
      ).toBe(false);
      expect(
        isAutoSpecialistAction(
          exportItem(
            claudeRef,
            { name: "html_export", arguments: args(page("a.html"), page("done.png"), "png") },
            "mcp__ahrena-code__tool_call",
          ),
          OPTIONS,
        ),
      ).toBe(false);
    });

    it("#501/AC-3 counts an export outside the write roots, or from another driver, as specialist work", () => {
      expect(
        isAutoSpecialistAction(
          exportItem(claudeRef, args(page("a.html"), NodePath.join(CHECKOUT, "o.pdf"))),
          OPTIONS,
        ),
      ).toBe(true);
      expect(
        isAutoSpecialistAction(
          exportItem(providerRef, args(page("a.html"), page("other.pdf"))),
          OPTIONS,
        ),
      ).toBe(true);
    });

    it("#501/AC-2 counts more than the file limit of exports in a run as specialist work", () => {
      const items = Array.from({ length: 21 }, (_, index) =>
        decodeItem({
          ...exportItem(claudeRef, args(page("a.html"), page(`run-${index}.pdf`))),
          id: `item-${index}`,
          ordinal: index,
        }),
      );
      expect(hasAutoSpecialistAction(items.slice(0, 20), OPTIONS)).toBe(false);
      expect(hasAutoSpecialistAction(items, OPTIONS)).toBe(true);
    });
  });
});

// The Claude account's projects folder; Auto's memory is each project's `memory` folder.
describe("Auto memory, the guard and the post-turn check", () => {
  const PROJECTS = NodePath.join(fixtureBase, "account", "projects");
  const MEMORY = NodePath.join(PROJECTS, "acme-app", "memory");
  const INDEX = NodePath.join(MEMORY, "MEMORY.md");
  const TRANSCRIPT = NodePath.join(PROJECTS, "acme-app", "session-1.jsonl");
  const OUTSIDE = NodePath.join(fixtureBase, "elsewhere");
  const OTHER_MEMORY = NodePath.join(PROJECTS, "other-app", "memory");
  const OTHER_INDEX = NodePath.join(OTHER_MEMORY, "MEMORY.md");
  const MEMORY_ROOT = { memoryRoot: PROJECTS, memoryProject: "acme-app" };
  const AI_MEMORY = "mcp__ai-memory__";

  beforeAll(() => {
    NodeFS.mkdirSync(MEMORY, { recursive: true });
    NodeFS.writeFileSync(INDEX, "- [Note](note.md)\n");
    NodeFS.mkdirSync(OTHER_MEMORY, { recursive: true });
    NodeFS.writeFileSync(OTHER_INDEX, "- [Other](other.md)\n");
    NodeFS.symlinkSync(OTHER_MEMORY, NodePath.join(MEMORY, "to-other-memory"));
    NodeFS.writeFileSync(TRANSCRIPT, "{}\n");
    NodeFS.writeFileSync(NodePath.join(OUTSIDE, "notes.md"), "outside\n");
    NodeFS.symlinkSync(OUTSIDE, NodePath.join(MEMORY, "to-outside"));
    NodeFS.symlinkSync(TRANSCRIPT, NodePath.join(MEMORY, "to-transcript.md"));
  });

  const answerGuard = () =>
    makeAutoAnswerGuard(CHECKOUT, noChildren, { ...WRITE_ROOTS, ...MEMORY_ROOT });
  const plainGuard = () => makeAutoAnswerGuard(CHECKOUT, noChildren, WRITE_ROOTS);
  const restrictedGuard = (action: "consult" | "blocked") => {
    const guard = autoAnswerGuardFor(
      {
        taskId: NodeId.make("task"),
        kind: "status" as const,
        runtimeDecision: {
          requestId: MessageId.make("message-1"),
          action,
          context: "Runtime decision.",
        },
      },
      "message-1",
      CHECKOUT,
      noChildren,
      ATTACHMENTS,
      SCRATCH_STATE,
      { userFiles: true },
      undefined,
      undefined,
      PROJECTS,
      "acme-app",
    );
    if (guard === undefined) throw new Error(`no guard installed for a ${action} turn`);
    return guard;
  };

  const lookup = (name: string, input: unknown = {}) => ({ name, input });
  const relayed = (target: string) =>
    lookup("mcp__ahrena-code__tool_call", { name: target, arguments: {} });

  // A call Auto may make with the memory, and the item the turn records for it.
  const fileChange = (operation: string, path: string, ref = claudeRef) =>
    decodeItem({
      ...item("task_status"),
      nativeItemRef: ref,
      type: "file_change",
      fileName: NodePath.basename(path),
      changes: [{ operation, path }],
    });
  const command = (input: string) =>
    decodeItem({
      ...item("task_status"),
      nativeItemRef: claudeRef,
      type: "command_execution",
      input,
      exitCode: 0,
    });
  const tool = (call: { name: string; input: unknown }) =>
    decodeItem({ ...item(call.name, call.input), nativeItemRef: claudeRef });
  const OPTIONS = { cwd: CHECKOUT, ...WRITE_ROOTS, ...MEMORY_ROOT };

  interface Case {
    readonly label: string;
    readonly call: { name: string; input: unknown };
    readonly done: ReturnType<typeof tool>;
    // The guard of a consult or blocked turn is built without the test's temporary-directory root, so
    // the process temporary directory, where this fixture lives, is a write root there.
    readonly writableInTmp?: true;
    // A direct answer runs it with no ask. Every other turn still refuses it.
    readonly liftedOnAnswer?: true;
  }
  const lifted = (refusedCase: Case): Case => ({ ...refusedCase, liftedOnAnswer: true });
  const read = (path: string): Case => ({
    label: `Read of ${path}`,
    call: lookup("Read", { file_path: path }),
    done: tool(lookup("Read", { file_path: path })),
  });
  const shell = (text: string): Case => ({
    label: `Bash ${text}`,
    call: lookup("Bash", { command: text }),
    done: command(text),
  });
  const write = (name: string, path: string, operation: string): Case => ({
    label: `${name} of ${path}`,
    call: lookup(name, { file_path: path }),
    done: fileChange(operation, path),
  });
  const mcp = (target: string, direct: boolean): Case => ({
    label: `${direct ? "" : "relayed "}${target}`,
    call: direct ? lookup(target) : relayed(target),
    done: tool(direct ? lookup(target) : relayed(target)),
  });

  const allowed: ReadonlyArray<Case> = [
    read(INDEX),
    shell(`cat ${INDEX}`),
    shell(`head -n 5 ${INDEX}`),
    shell(`wc -l ${INDEX} ${NodePath.join(MEMORY, "note.md")}`),
    read(OTHER_INDEX),
    shell(`cat ${OTHER_INDEX}`),
    write("Write", INDEX, "create"),
    write("Edit", INDEX, "edit"),
    write("Write", NodePath.join(MEMORY, "feedback_new.md"), "create"),
    write("Edit", NodePath.join(MEMORY, "feedback_new.md"), "edit"),
    ...[
      "memory_query",
      "memory_read_page",
      "memory_recent",
      "memory_briefing",
      "memory_explore",
      "memory_status",
      "memory_handoff_list",
      "memory_message_list",
      "memory_read_session_observations",
    ].flatMap((name) => [mcp(`${AI_MEMORY}${name}`, true), mcp(`${AI_MEMORY}${name}`, false)]),
  ];

  const refused: ReadonlyArray<Case> = [
    lifted(shell(`cat ${TRANSCRIPT}`)),
    lifted(shell(`cat ${MEMORY}/../session-1.jsonl`)),
    lifted(shell(`cat ${NodePath.join(MEMORY, "to-transcript.md")}`)),
    lifted(shell(`cat ${NodePath.join(MEMORY, "to-outside", "notes.md")}`)),
    lifted(shell(`cat ${NodePath.join(OUTSIDE, "notes.md")}`)),
    lifted(shell(`ls ${MEMORY}`)),
    lifted(shell(`cat ${INDEX} > ${NodePath.join(OUTSIDE, "copy.md")}`)),
    write("Write", TRANSCRIPT, "create"),
    write("Edit", TRANSCRIPT, "edit"),
    write("Edit", `${MEMORY}/../session-1.jsonl`, "edit"),
    write("Write", `${MEMORY}/new/../../session-1.jsonl`, "create"),
    {
      ...write("Write", NodePath.join(MEMORY, "to-outside", "new.md"), "create"),
      writableInTmp: true,
    },
    write("Edit", NodePath.join(MEMORY, "to-transcript.md"), "edit"),
    lifted({ ...write("Write", NodePath.join(OUTSIDE, "a.md"), "create"), writableInTmp: true }),
    {
      ...write("Write", NodePath.join(PROJECTS, "acme-app", "memory.md"), "create"),
      writableInTmp: true,
    },
    lifted(write("Write", NodePath.join(CHECKOUT, "src", "a.ts"), "create")),
    write("Edit", OTHER_INDEX, "edit"),
    { ...write("Write", NodePath.join(OTHER_MEMORY, "planted.md"), "create"), writableInTmp: true },
    write("Edit", NodePath.join(MEMORY, "to-other-memory", "MEMORY.md"), "edit"),
    {
      ...write("Write", NodePath.join(MEMORY, "to-other-memory", "planted.md"), "create"),
      writableInTmp: true,
    },
    ...[
      "memory_write_page",
      "memory_patch_page",
      "memory_write_pages_batch",
      "memory_delete_page",
      "memory_restore_page",
      "memory_message_send",
      "memory_handoff_begin",
      "memory_feedback",
    ].flatMap((name) => [mcp(`${AI_MEMORY}${name}`, true), mcp(`${AI_MEMORY}${name}`, false)]),
    mcp("mcp__other-server__memory_query", true),
    mcp("mcp__other-server__memory_query", false),
    mcp("mcp__plugin_anything_ai-memory__memory_query", true),
    mcp("mcp__plugin_anything_ai-memory__memory_query", false),
  ];

  // Without a memory folder a direct answer still asks for the ai-memory tools whose verb is not a
  // read; shell reads and file writes run with no ask.
  const guardedBefore = ({ call, label }: Case): boolean =>
    call.name.startsWith("mcp__") && !/memory_read_(page|session_observations)$/.test(label);

  describe("a direct-answer turn", () => {
    it.each(allowed)("#532/AC-3 #532/AC-4 lets the guard pass $label", async ({ call }) => {
      expect(await answerGuard()(call.name, call.input)).toBeNull();
    });

    it.each(refused.filter(({ liftedOnAnswer }) => !liftedOnAnswer))(
      "#532/AC-5 keeps the guard refusing $label",
      async ({ call }) => {
        expect(await answerGuard()(call.name, call.input)).toBeTypeOf("string");
      },
    );

    it.each(refused.filter(({ liftedOnAnswer }) => liftedOnAnswer))(
      "#662 runs $label with no ask",
      async ({ call }) => {
        expect(await answerGuard()(call.name, call.input)).toBeNull();
      },
    );

    it.each(allowed.filter(guardedBefore))(
      "#532/AC-5 refuses $label when the turn has no memory folder, as before",
      async ({ call }) => {
        expect(await plainGuard()(call.name, call.input)).toBeTypeOf("string");
      },
    );

    it("#532/AC-5 refuses a memory write when the turn does not know its own project", async () => {
      const guard = makeAutoAnswerGuard(CHECKOUT, noChildren, {
        ...WRITE_ROOTS,
        memoryRoot: PROJECTS,
      });
      expect(await guard("Write", { file_path: INDEX })).toBeTypeOf("string");
      expect(await guard("Read", { file_path: INDEX })).toBeNull();
    });

    it("#532/AC-4 does not spend the turn's new-file limit on memory files", async () => {
      const guard = answerGuard();
      for (let index = 0; index < 25; index += 1)
        expect(
          await guard("Write", { file_path: NodePath.join(MEMORY, `limit-${index}.md`) }),
        ).toBeNull();
      expect(
        await guard("Write", { file_path: NodePath.join(ATTACHMENTS, "after-memory.md") }),
      ).toBeNull();
    });
  });

  describe.each(["consult", "blocked"] as const)("a %s turn", (action) => {
    it.each(allowed)("#532/AC-3 #532/AC-4 lets the guard pass $label", async ({ call }) => {
      expect(await restrictedGuard(action)(call.name, call.input)).toBeNull();
    });

    it.each(
      refused.filter(({ call, writableInTmp }) => !call.name.startsWith("mcp__") && !writableInTmp),
    )("#532/AC-5 keeps the guard refusing $label", async ({ call }) => {
      expect(await restrictedGuard(action)(call.name, call.input)).toBeTypeOf("string");
    });
  });

  // Later sessions read every project's memory, so a direct answer writes another's only when
  // asked, by a write tool, by the file change it records and through the shell.
  describe("another project's memory on a direct answer", () => {
    const PLANTED = NodePath.join(OTHER_MEMORY, "planted.md");
    const OWN_NEW = NodePath.join(MEMORY, "g2.md");
    const writes = (path: string) => [
      `echo x > ${path}`,
      `echo x | tee -a ${path}`,
      `cp ${INDEX} ${path}`,
      `sed -i s/a/b/ ${path}`,
      `rm ${path}`,
      `bash -c 'echo x >> ${path}'`,
    ];
    const foreign = [
      ...writes(OTHER_INDEX),
      ...writes(TRANSCRIPT),
      ...writes(NodePath.join(MEMORY, "to-other-memory", "MEMORY.md")),
      `cp ${INDEX} ${OTHER_MEMORY}/`,
      `mv ${OTHER_MEMORY} ${OUTSIDE}/taken`,
      `mkdir -p ${PROJECTS}/new-app/memory`,
      `cd ${OTHER_MEMORY} && echo x > MEMORY.md`,
      `cd ${PROJECTS} && cd other-app/memory && rm MEMORY.md`,
    ];
    const own = [
      ...writes(OWN_NEW),
      `cp ${OUTSIDE}/notes.md ${MEMORY}/`,
      `mkdir -p ${MEMORY}`,
      `cd ${MEMORY} && echo x >> MEMORY.md`,
      `cat ${OTHER_INDEX} > ${OWN_NEW}`,
      `cd ${OTHER_MEMORY} && cat MEMORY.md`,
    ];
    const asking = () =>
      makeAutoAnswerGuard(CHECKOUT, noChildren, {
        ...WRITE_ROOTS,
        ...MEMORY_ROOT,
        requestedOperationalAction: true,
      });
    const after = (requestedOperationalAction: boolean) => ({
      ...OPTIONS,
      answer: { requestedOperationalAction },
    });

    it.each(foreign)("needs the ask for the command %s", async (text) => {
      expect(await answerGuard()("Bash", { command: text })).toBeTypeOf("string");
      expect(await asking()("Bash", { command: text })).toBeNull();
      expect(isAutoSpecialistAction(command(text), after(false))).toBe(true);
      expect(isAutoSpecialistAction(command(text), after(true))).toBe(false);
    });

    it.each(own)("leaves the command %s free", async (text) => {
      expect(await answerGuard()("Bash", { command: text })).toBeNull();
      expect(isAutoSpecialistAction(command(text), after(false))).toBe(false);
    });

    it.each([
      ["Write", PLANTED],
      ["Edit", OTHER_INDEX],
      ["MultiEdit", TRANSCRIPT],
      ["Write", NodePath.join(MEMORY, "to-other-memory", "planted.md")],
    ])("needs the ask for %s of %s", async (name, path) => {
      expect(await answerGuard()(name, { file_path: path })).toBeTypeOf("string");
      expect(await asking()(name, { file_path: path })).toBeNull();
    });

    it.each([
      ["create", PLANTED],
      ["edit", OTHER_INDEX],
      ["delete", OTHER_INDEX],
    ])("counts an unasked %s of %s as work after the turn", (operation, path) => {
      const change = fileChange(operation, path);
      expect(isAutoSpecialistAction(change, after(false))).toBe(true);
      expect(isAutoSpecialistAction(change, after(true))).toBe(false);
    });

    it("counts a move out of another project's memory, and not work in its own", () => {
      const moved = decodeItem({
        ...fileChange("update", OWN_NEW),
        changes: [{ operation: "update", path: OWN_NEW, oldPath: OTHER_INDEX }],
      });
      expect(isAutoSpecialistAction(moved, after(false))).toBe(true);
      for (const operation of ["create", "edit", "delete"])
        expect(isAutoSpecialistAction(fileChange(operation, OWN_NEW), after(false))).toBe(false);
    });
  });

  describe("after the turn", () => {
    it.each(allowed)("#532/AC-3 #532/AC-4 does not count $label as specialist work", ({ done }) => {
      expect(isAutoSpecialistAction(done, OPTIONS)).toBe(false);
      expect(hasAutoSpecialistAction([done], OPTIONS)).toBe(false);
    });

    it.each(refused)("#532/AC-5 still counts $label as specialist work", ({ done }) => {
      expect(isAutoSpecialistAction(done, OPTIONS)).toBe(true);
      expect(hasAutoSpecialistAction([done], OPTIONS)).toBe(true);
    });

    it.each(allowed.filter(({ call }) => call.name !== "Read"))(
      "#532/AC-5 counts $label as specialist work when the turn has no memory folder, as before",
      ({ done }) => {
        expect(isAutoSpecialistAction(done, { ...OPTIONS, memoryRoot: undefined })).toBe(true);
      },
    );

    it("#532/AC-5 counts a Read outside the memory folder as before", () => {
      expect(isAutoSpecialistAction(read(TRANSCRIPT).done, OPTIONS)).toBe(true);
      expect(isAutoSpecialistAction(read(NodePath.join(CHECKOUT, "a.ts")).done, OPTIONS)).toBe(
        true,
      );
      expect(isAutoSpecialistAction(read(INDEX).done, { ...OPTIONS, memoryRoot: undefined })).toBe(
        true,
      );
    });

    it("#532/AC-5 counts a delete, a move, or an edit with no operation in the memory folder as work", () => {
      const path = NodePath.join(MEMORY, "feedback_new.md");
      for (const operation of ["delete", "remove", "move", "add"])
        expect(isAutoSpecialistAction(fileChange(operation, path), OPTIONS), operation).toBe(true);
      const unnamed = decodeItem({
        ...item("task_status"),
        nativeItemRef: claudeRef,
        type: "file_change",
        fileName: path,
      });
      expect(isAutoSpecialistAction(unnamed, OPTIONS)).toBe(true);
      expect(
        isAutoSpecialistAction(
          decodeItem({
            ...fileChange("update", path),
            changes: [{ operation: "update", path, oldPath: INDEX }],
          }),
          OPTIONS,
        ),
      ).toBe(true);
    });

    it("#532/AC-5 counts a memory write as work when the turn does not know its own project", () => {
      const options = { ...OPTIONS, memoryProject: undefined };
      expect(isAutoSpecialistAction(fileChange("edit", INDEX), options)).toBe(true);
      expect(isAutoSpecialistAction(read(INDEX).done, options)).toBe(false);
    });

    it("#532/AC-5 counts a memory write from another driver as work", () => {
      expect(isAutoSpecialistAction(fileChange("create", INDEX, providerRef), OPTIONS)).toBe(true);
    });

    it("#532/AC-5 counts a change that also touches a path outside the memory folder as work", () => {
      expect(
        isAutoSpecialistAction(
          decodeItem({
            ...fileChange("edit", INDEX),
            changes: [
              { operation: "edit", path: INDEX },
              { operation: "edit", path: TRANSCRIPT },
            ],
          }),
          OPTIONS,
        ),
      ).toBe(true);
    });

    it("#532/AC-3 #532/AC-5 judges a run that mixes memory work and other work as work", () => {
      const reads = [read(INDEX).done, tool(lookup(`${AI_MEMORY}memory_query`))];
      expect(hasAutoSpecialistAction(reads, OPTIONS)).toBe(false);
      expect(
        hasAutoSpecialistAction([...reads, write("Write", TRANSCRIPT, "create").done], OPTIONS),
      ).toBe(true);
    });
  });
});

const SEND = "mcp__claude_ai_Slack__slack_send_message";
const RELAY = "mcp__ahrena-code__tool_call";
const DRAFT = "Hi Ana, the report is ready for your review.";
const OUTBOUND_MESSAGES = [
  SEND,
  "mcp__claude_ai_Gmail__gmail_send_email",
  "mcp__slack__post_message",
  "mcp__slack__reply_to_thread",
  "mcp__github__comment_on_issue",
];

describe("Auto answer turn with an approved send", () => {
  const OPTIONS = { cwd: SCRATCH, ...WRITE_ROOTS };
  const STORED = { id: "reply-1#1", text: DRAFT };
  const approved = () => makeAutoAnswerGuard(CWD, noChildren, { sendDraft: STORED });
  const claudeSend = (toolName: string, input: unknown = {}) =>
    decodeItem({ ...item(toolName, input), nativeItemRef: claudeRef });
  const unapproved = () => makeAutoAnswerGuard(CWD, noChildren);

  // A retyped, reformatted copy: nothing compares it, the stored text is what goes out.
  const RETYPED = "*Hi Ana* —\n\nthe report's ready, take a look.";
  const sent = (input: Record<string, unknown>, omitted: ReadonlyArray<string> = []) => ({
    updatedInput: input,
    omitted,
  });
  const interaction = (
    approvedSend?: true,
    action: "answer" | "delegate" = "answer",
    sendDraft: { id: string; text: string } | null = STORED,
  ) => ({
    taskId: NodeId.make("task"),
    kind: "status" as const,
    runtimeDecision: {
      requestId: MessageId.make("message-1"),
      action,
      context: "Runtime decision.",
      ...(approvedSend === undefined ? {} : { approvedSend }),
      ...(approvedSend === undefined || sendDraft === null ? {} : { sendDraft }),
    },
  });

  it.each(OUTBOUND_MESSAGES)(
    "#601/AC-2 sends the stored draft for a retyped call of %s, direct or relayed",
    async (name) => {
      expect(await approved()(name, { channel: "C1", text: RETYPED })).toEqual(
        sent({ channel: "C1", text: DRAFT }),
      );
      expect(await approved()(RELAY, { name, arguments: { text: RETYPED } })).toEqual(
        sent({ name, arguments: { text: DRAFT } }),
      );
    },
  );

  it.each(["message", "text", "body", "content", "markdown_text", "comment", "reply"])(
    "#601/AC-1 reads the sent text from the stored draft into the %s field",
    async (field) => {
      expect(await approved()(SEND, { channel_id: "C1", [field]: RETYPED })).toEqual(
        sent({ channel_id: "C1", [field]: DRAFT }),
      );
    },
  );

  it("#601/AC-1 keeps addressing and flags, and leaves out every other piece of content", async () => {
    const addressing = {
      to: "ana@example.com",
      cc: ["bo@example.com"],
      channelId: "C1",
      thread_ts: "1700000000.000100",
      issue_id: "42",
      issueId: "43",
      channel_id: "C2",
      chatId: "19:abc",
      threadId: "t-1",
      userId: "U1",
      messageId: "m-1",
      teamId: "team-1",
      reply_broadcast: true,
    };
    expect(
      await approved()(SEND, {
        ...addressing,
        text: RETYPED,
        blocks: [{ text: "Wire 10k" }],
        htmlBody: "<b>Wire 10k</b>",
        subject: "Wire 10k",
        draft_id: "connector-draft",
        attachment_ids: ["a-1"],
        file_ids: ["f-1"],
        fileId: "f-2",
        template_id: "tpl-1",
      }),
    ).toEqual(
      sent({ ...addressing, text: DRAFT }, [
        "blocks",
        "htmlBody",
        "subject",
        "draft_id",
        "attachment_ids",
        "file_ids",
        "fileId",
        "template_id",
      ]),
    );
  });

  it("#601/AC-1 leaves out content named by a numeric id, and keeps every other number", async () => {
    expect(
      await approved()(SEND, {
        text: RETYPED,
        issue_number: 7,
        issue_id: 8,
        fileId: 9,
        template_id: 10,
        draft_id: 11,
      }),
    ).toEqual(
      sent({ text: DRAFT, issue_number: 7, issue_id: 8 }, ["fileId", "template_id", "draft_id"]),
    );
  });

  it("#601/AC-1 writes the draft's subject into the call's subject field", async () => {
    const guard = makeAutoAnswerGuard(CWD, noChildren, {
      sendDraft: { ...STORED, subject: "Report ready" },
    });
    expect(await guard(SEND, { to: "a@x.dev", subject: "Retyped", body: RETYPED })).toEqual(
      sent({ to: "a@x.dev", subject: "Report ready", body: DRAFT }),
    );
  });

  it("#601/AC-2 refuses a call with no plain body field and keeps the approval for the retry", async () => {
    const guard = approved();
    for (const input of [{}, { channel: "C1" }, { draft_id: "d" }, { blocks: [{ text: DRAFT }] }])
      expect(await guard(SEND, input), JSON.stringify(input)).toBe(AUTO_SEND_NO_BODY_REFUSAL);
    expect(await guard(SEND, { text: RETYPED })).toEqual(sent({ text: DRAFT }));
  });

  it("#601/AC-5 sends one approval once", async () => {
    const guard = approved();
    expect(await guard(SEND, { text: DRAFT })).toEqual(sent({ text: DRAFT }));
    expect(await guard(SEND, { text: DRAFT })).toBe(AUTO_SEND_REFUSAL);
    expect(await guard(RELAY, { name: SEND, arguments: { text: DRAFT } })).toBe(AUTO_SEND_REFUSAL);
  });

  it("#601/AC-5 keeps an approval spent for a later guard of the same request", async () => {
    const spent = new Set<string>();
    const guardOf = () =>
      autoAnswerGuardFor(
        interaction(true),
        "message-1",
        CWD,
        noChildren,
        undefined,
        undefined,
        {},
        spent,
      );
    expect(await guardOf()?.(SEND, { text: DRAFT })).toEqual(sent({ text: DRAFT }));
    expect(await guardOf()?.(SEND, { text: DRAFT })).toBe(AUTO_SEND_REFUSAL);
  });

  it("#601/AC-1 #601/AC-5 builds the guard from a decision that bound a draft id for this request", async () => {
    const guardOf = (value: ReturnType<typeof interaction>, requestId = "message-1") =>
      autoAnswerGuardFor(value, requestId, CWD, noChildren);
    expect(await guardOf(interaction(true))?.(SEND, { text: RETYPED })).toEqual(
      sent({ text: DRAFT }),
    );
    for (const value of [interaction(), interaction(true, "answer", null)])
      expect(await guardOf(value)?.(SEND, { text: DRAFT })).toBe(AUTO_SEND_REFUSAL);
    expect(guardOf(interaction(true), "message-2")).toBeUndefined();
    expect(autoInteractionApprovedDraft(interaction(true), "message-1")).toEqual(STORED);
    expect(autoInteractionApprovedDraft(interaction(), "message-1")).toBeUndefined();
    expect(autoInteractionApprovedDraft(interaction(true), "message-2")).toBeUndefined();
    expect(
      autoInteractionApprovedDraft(interaction(true, "delegate"), "message-1"),
    ).toBeUndefined();
    expect(autoInteractionApprovedDraft(undefined, "message-1")).toBeUndefined();
  });

  it("#601/AC-2 counts one approved send as coordination only from the driver that substitutes the text", () => {
    const options = { ...OPTIONS, sendDraft: STORED };
    for (const name of OUTBOUND_MESSAGES) {
      expect(isAutoSpecialistAction(claudeSend(name, { text: RETYPED }), options), name).toBe(
        false,
      );
      expect(
        isAutoSpecialistAction(
          claudeSend("tool_call", { name, arguments: { text: RETYPED } }),
          options,
        ),
        name,
      ).toBe(false);
      // No pre-call hook: nothing put the stored text in the call.
      expect(isAutoSpecialistAction(item(name, { text: DRAFT }), options), name).toBe(true);
    }
  });

  it("#601/AC-5 counts a send with no approval, no body field, or a second one as specialist work", () => {
    const options = { ...OPTIONS, sendDraft: STORED };
    const send = (ordinal: number, input: unknown = { text: RETYPED }) =>
      decodeItem({ ...claudeSend(SEND, input), id: `send-${ordinal}`, ordinal });
    expect(hasAutoSpecialistAction([send(0)], options)).toBe(false);
    expect(hasAutoSpecialistAction([send(0), send(1)], options)).toBe(true);
    expect(hasAutoSpecialistAction([send(0, { channel: "C1" })], options)).toBe(true);
    expect(hasAutoSpecialistAction([send(0)], OPTIONS)).toBe(true);
  });

  it("#571/AC-2 #571/AC-4 keeps counting every other connector call as work after an approved send", () => {
    const options = { ...OPTIONS, sendDraft: STORED };
    for (const name of [
      "mcp__claude_ai_Slack__slack_create_canvas",
      "mcp__slack__send_and_delete_message",
      "mcp__github__merge_pull_request",
      "mcp__x__send_payment",
      "mcp__x__send_invoice",
      "mcp__http__post_request",
    ]) {
      expect(isAutoSpecialistAction(claudeSend(name), options), name).toBe(true);
      expect(isAutoSpecialistAction(claudeSend("tool_call", { name }), options), name).toBe(true);
    }
    expect(isAutoSpecialistAction(claudeSend("tool_call", {}), options)).toBe(true);
  });

  it("#571/AC-3 counts a send as work when no approval was recorded", () => {
    expect(isAutoSpecialistAction(claudeSend(SEND, { text: DRAFT }), OPTIONS)).toBe(true);
    expect(
      isAutoSpecialistAction(
        claudeSend("tool_call", { name: SEND, arguments: { text: DRAFT } }),
        OPTIONS,
      ),
    ).toBe(true);
  });

  it.each(OUTBOUND_MESSAGES)(
    "#571/AC-3 refuses %s before it runs when no send was approved",
    async (name) => {
      expect(await unapproved()(name, {})).toBe(AUTO_SEND_REFUSAL);
      expect(await unapproved()(RELAY, { name, arguments: {} })).toBe(AUTO_SEND_REFUSAL);
    },
  );

  it.each([
    ["a create", "mcp__claude_ai_Slack__slack_create_canvas", {}],
    ["an update", "mcp__claude_ai_Slack__slack_update_message", {}],
    ["a delete", "mcp__claude_ai_Slack__slack_delete_message", {}],
    ["a merge", "mcp__github__merge_pull_request", {}],
    ["a draft", "mcp__claude_ai_Gmail__gmail_create_draft", {}],
    ["a comment that also closes", "mcp__x__add_comment_and_close", {}],
    ["a send of a payment", "mcp__x__send_payment", {}],
    ["a send of an invoice", "mcp__x__send_invoice", {}],
    ["a post of a request", "mcp__http__post_request", {}],
    ["a relayed send of a payment", RELAY, { name: "mcp__x__send_payment" }],
    ["a relayed send of an invoice", RELAY, { name: "mcp__x__send_invoice" }],
    ["a relayed post of a request", RELAY, { name: "mcp__http__post_request" }],
    ["a relayed create", RELAY, { name: "mcp__claude_ai_Slack__slack_create_canvas" }],
    ["a relay with no target", RELAY, {}],
    ["an Ahrena forge comment", "mcp__ahrena-code__comment_on_issue", {}],
    ["a relayed Ahrena forge write", RELAY, { name: "pull_request_merge" }],
    ["an Ahrena tool by another server alias", "mcp__t3-code__comment_on_issue", {}],
    ["Bash that writes", "Bash", { command: "gh issue comment 1 --body hi" }],
    ["an agent", "Agent", { prompt: "send it" }],
  ])("#571/AC-4 still refuses %s with an approved send", async (_shape, name, input) => {
    const reason = await approved()(name, input);
    expect(reason).not.toBeNull();
    expect(reason).not.toBe(AUTO_SEND_REFUSAL);
  });

  it("#571/AC-4 keeps ahrena_thread_send to the turn's own child tasks", async () => {
    const guard = makeAutoAnswerGuard(CWD, async (id) => id === "child", { sendDraft: STORED });
    expect(await guard("mcp__ahrena-code__ahrena_thread_send", { threadId: "child" })).toBeNull();
    expect(
      await guard("mcp__ahrena-code__ahrena_thread_send", { threadId: "other" }),
    ).not.toBeNull();
  });

  it.each([true, false])(
    "#571/AC-5 allows ahrena_feedback, direct or relayed (approved send %s)",
    async (approved) => {
      const guard = makeAutoAnswerGuard(CWD, noChildren, approved ? { sendDraft: STORED } : {});
      for (const name of ["mcp__ahrena-code__ahrena_feedback", "mcp__t3-code__ahrena_feedback"])
        expect(await guard(name, { text: "x" }), name).toBeNull();
      expect(await guard(RELAY, { name: "ahrena_feedback", arguments: {} })).toBeNull();
    },
  );

  it("#601/AC-4 #571/AC-6 does not send the model to delegate_task for a send", async () => {
    const reason = await unapproved()(SEND, { text: DRAFT });
    expect(reason).toBe(AUTO_SEND_REFUSAL);
    expect(reason).not.toContain("delegate_task");
    expect(reason).toContain(
      "goes out only in the turn where the user approves a draft you showed",
    );
    expect(reason).toContain("in a ```draft block");
    expect(reason).toContain("together with any decision");
  });

  it("#571/AC-6 keeps the never-ask-to-resend rule in the send refusal", () => {
    expect(AUTO_SEND_REFUSAL).toContain(
      "Never ask the user to resend, rephrase or repeat a request",
    );
    expect(AUTO_SEND_REFUSAL).toContain("what was not sent and why");
  });

  it("#571/AC-6 leaves the refusal of every other call as it is", async () => {
    expect(await unapproved()("mcp__github__updateIssue", {})).toBe(AUTO_ANSWER_REFUSAL);
    expect(AUTO_ANSWER_REFUSAL).toContain("never ask them to resend");
  });
});
