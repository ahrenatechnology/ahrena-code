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
  AUTO_ANSWER_REFUSAL,
  AUTO_READ_ONLY_ACCEPTED_EXAMPLES,
  AUTO_READ_ONLY_REFUSED_EXAMPLES,
  AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION,
  AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION,
  AUTO_COORDINATION_NO_ACTION_INSTRUCTION,
  AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION,
  autoAnswerGuardFor,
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

beforeAll(() => {
  NodeFS.mkdirSync(NodePath.join(CHECKOUT, "src"), { recursive: true });
  NodeChildProcess.execFileSync("git", ["init", "--quiet", CHECKOUT], { stdio: "ignore" });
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
    expect(text).toContain("must not change files, run commands that write, or send messages");
    expect(text).not.toContain("must not run commands, change files");
  });

  it.each([
    ["no action", AUTO_COORDINATION_NO_ACTION_INSTRUCTION],
    ["held, no action", AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION],
    ["topics, no action", AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION],
    ["held topics, no action", AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION],
    ["administrative", AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT],
    ["administrative topics", AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT],
    ["answer refusal", AUTO_ANSWER_REFUSAL],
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
      AUTO_ANSWER_REFUSAL,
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
      AUTO_ANSWER_REFUSAL,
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
    for (const text of [AUTO_COORDINATION_NO_ACTION_INSTRUCTION, AUTO_ANSWER_REFUSAL]) {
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
    for (const text of [AUTO_COORDINATION_NO_ACTION_INSTRUCTION, AUTO_ANSWER_REFUSAL]) {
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
    for (const text of [AUTO_COORDINATION_NO_ACTION_INSTRUCTION, AUTO_ANSWER_REFUSAL]) {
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

describe("Auto answer turn guard", () => {
  // A lookup under `answer` must not become a send, reply or write, however the tool is named.
  it.each([
    ["snake case", "mcp__claude_ai_Slack__slack_send_message", {}],
    ["camel case", "mcp__github__updateIssue", {}],
    ["an Ahrena forge write", "mcp__ahrena-code__comment_on_issue", {}],
    ["a relayed forge write", "mcp__ahrena-code__tool_call", { name: "pull_request_merge" }],
  ])("#232/AC-1 refuses %s and points at delegate_task", async (_shape, name, input) => {
    const reason = await makeAutoAnswerGuard(CWD, noChildren)(name, input);
    expect(reason).toBe(AUTO_ANSWER_REFUSAL);
    expect(reason).toContain("delegate_task");
  });

  it.each([
    ["Ahrena coordination", "mcp__ahrena-code__delegate_task", {}],
    ["a relayed coordination tool", "mcp__ahrena-code__tool_call", { name: "task_status" }],
    ["ToolSearch", "ToolSearch", { query: "x" }],
  ])("allows %s", async (_shape, name, input) => {
    expect(await makeAutoAnswerGuard(CWD, noChildren)(name, input)).toBeNull();
  });

  it("#232/AC-1 allows one file and refuses a second distinct file, however often it returns", async () => {
    const guard = makeAutoAnswerGuard(CWD, noChildren);
    expect(await guard("Write", { file_path: "/w/a.md" })).toBeNull();
    expect(await guard("Write", { file_path: "/w/b.md" })).toBe(AUTO_ANSWER_REFUSAL);
    expect(await guard("Edit", { file_path: "/w/a.md" })).toBeNull();
    expect(await guard("NotebookEdit", { notebook_path: "/w/n.ipynb" })).toBe(AUTO_ANSWER_REFUSAL);
    // A new turn gets a new guard, so its first write is allowed again.
    expect(
      await makeAutoAnswerGuard(CWD, noChildren)("Write", { file_path: "/w/b.md" }),
    ).toBeNull();
  });
});

describe("Auto answer turn guard, built-in tools", () => {
  // Any built-in the guard does not list is refused; Bash is judged by its command, below.
  it.each([["a tool nobody listed", "SomethingNew", {}]])(
    "#232/AC-1 refuses %s",
    async (_shape, name, input) => {
      const reason = await makeAutoAnswerGuard(CWD, noChildren)(name, input);
      expect(reason).toBe(AUTO_ANSWER_REFUSAL);
      expect(reason).toContain("delegate_task");
    },
  );

  it("#232/AC-1 lets a read built-in run", async () => {
    expect(await makeAutoAnswerGuard(CWD, noChildren)("Read", { file_path: "/w/a.ts" })).toBeNull();
  });

  it("#232/AC-1 keeps delegate_task allowed", async () => {
    expect(
      await makeAutoAnswerGuard(CWD, noChildren)("mcp__ahrena-code__delegate_task", {}),
    ).toBeNull();
  });
});

describe("Auto answer turn guard, Bash", () => {
  const bash = (command: unknown) => makeAutoAnswerGuard(CHECKOUT, noChildren)("Bash", { command });

  it.each(["gh issue list -R o/r --milestone X", "ls", "ls src", "cat src/a.ts"])(
    "#478/AC-1 #478/AC-7 lets the read-only command %j run",
    async (command) => {
      expect(await bash(command)).toBeNull();
    },
  );

  it.each([
    "gh issue create",
    "gh api -X POST repos/o/r/issues",
    "ls > file",
    "find . -exec rm {} \\;",
    "find .",
    "echo $(rm -rf x)",
    "cat ~/.aws/credentials",
    "cat /etc/passwd",
    "cat ../x",
    "grep -R foo .",
    "rg -L foo",
    "jq -n 1",
    "",
    undefined,
    42,
  ])("#478/AC-2 #478/AC-7 refuses %j", async (command) => {
    expect(await bash(command)).toBe(AUTO_ANSWER_REFUSAL);
  });

  it.each(["rg TODO src", "rg TODO src | head -20", "rg foo", "rg --files", "rg -n foo ./src"])(
    "#478/AC-2 refuses the rg command %j",
    async (command) => {
      expect(await bash(command)).toBe(AUTO_ANSWER_REFUSAL);
    },
  );

  it("#478/AC-2 refuses a read through a symlink that leaves the checkout", async () => {
    NodeFS.symlinkSync(fixtureBase, NodePath.join(CHECKOUT, "escape"));
    try {
      expect(await bash("cat escape/home/x")).toBe(AUTO_ANSWER_REFUSAL);
      expect(await bash("ls escape")).toBe(AUTO_ANSWER_REFUSAL);
    } finally {
      NodeFS.rmSync(NodePath.join(CHECKOUT, "escape"));
    }
  });

  it("#478/AC-1 refuses every file read when the working directory is unknown", async () => {
    const guard = makeAutoAnswerGuard(null, noChildren);
    expect(await guard("Bash", { command: "ls" })).toBe(AUTO_ANSWER_REFUSAL);
    expect(await guard("Bash", { command: "gh issue list" })).toBeNull();
  });

  it("#478/AC-2 refuses a Bash call with no command", async () => {
    expect(await makeAutoAnswerGuard(CWD, noChildren)("Bash", {})).toBe(AUTO_ANSWER_REFUSAL);
  });

  it("#478/AC-4 no longer says the shell is refused outright", () => {
    expect(AUTO_ANSWER_REFUSAL).toContain("read-only shell lookups");
    expect(AUTO_ANSWER_REFUSAL).toContain("aws describe-* and list-* operations");
    expect(AUTO_ANSWER_REFUSAL).toContain("delegate_task");
  });

  it("#478/AC-4 states the remaining refusals in the refusal text", () => {
    expect(AUTO_ANSWER_REFUSAL).toContain("one line");
    expect(AUTO_ANSWER_REFUSAL).toContain("no redirection (not even 2>&1 or 2>/dev/null)");
    expect(AUTO_ANSWER_REFUSAL).toContain("no $, backticks or backslashes");
    expect(AUTO_ANSWER_REFUSAL).toContain("no unquoted globs, braces or parentheses");
  });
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
    expect(reason).toBe(AUTO_ANSWER_REFUSAL);
    expect(reason).toContain("delegate_task");
  });

  it("#232/AC-1 refuses a send when the child tasks cannot be read", async () => {
    const unreadable = async () => {
      throw new Error("store unavailable");
    };
    expect(await makeAutoAnswerGuard(CWD, unreadable)(SEND, { threadId: "child-1" })).toBe(
      AUTO_ANSWER_REFUSAL,
    );
  });

  it.each([
    ["no thread id", {}],
    ["a thread id of another environment", { threadId: "child-1", environmentId: "remote" }],
  ])("#232/AC-1 refuses a send with %s", async (_shape, input) => {
    expect(await makeAutoAnswerGuard(CWD, childrenOf("child-1"))(SEND, input)).toBe(
      AUTO_ANSWER_REFUSAL,
    );
  });

  it("#232/AC-1 judges the target of a relayed send by its own thread id", async () => {
    const guard = makeAutoAnswerGuard(CWD, childrenOf("child-1"));
    const relay = (threadId: string) => ({
      name: "ahrena_thread_send",
      arguments: { threadId, message: "x" },
    });
    expect(await guard(RELAY, relay("child-1"))).toBeNull();
    expect(await guard(RELAY, relay("other-top-level"))).toBe(AUTO_ANSWER_REFUSAL);
  });
});

describe("Auto answer turn guard, tool names", () => {
  // A write verb after the first word still makes the tool a write.
  it.each(["mcp__x__find_and_replace", "mcp__db__query", "mcp__web__fetch"])(
    "#232/AC-1 refuses %s",
    async (name) => {
      expect(await makeAutoAnswerGuard(CWD, noChildren)(name, {})).toBe(AUTO_ANSWER_REFUSAL);
    },
  );

  // A server word inside the tool name is still judged, and a write verb in any inflection counts.
  it.each([
    "mcp__notion_update__get_or_update_page",
    "mcp__mail_send__get_and_send",
    "mcp__Smart_Post__list_then_post",
    "mcp__x__get_or_upsert_row",
    "mcp__x__sends_message",
    "mcp__x__get_and_updates",
    "mcp__x__list_creating",
    "mcp__x__find_upserted",
    "mcp__x__get_submitted",
    "mcp__x__list_setting",
    "mcp__x__find_and_replies",
    "mcp__x__get_and_posts",
    "mcp__x__list_then_pushes",
    "mcp__x__find_or_sets",
    "mcp__x__list_merges",
  ])("#232/AC-1 refuses %s", async (name) => {
    expect(await makeAutoAnswerGuard(CWD, noChildren)(name, {})).toBe(AUTO_ANSWER_REFUSAL);
  });

  it.each([
    "mcp__x__list_comments",
    "mcp__x__get_merge_request",
    "mcp__github__list_commits",
    "mcp__x__list_posts",
    "mcp__slack__get_thread_replies",
    "mcp__github__list_workflow_runs",
  ])("#232/AC-1 lets the read %s run", async (name) => {
    expect(await makeAutoAnswerGuard(CWD, noChildren)(name, {})).toBeNull();
  });
});

describe("Auto answer turn guard, the one file", () => {
  // The single file stays inside the working directory and off agent configuration.
  it.each([
    "/etc/hosts",
    "../outside.md",
    "/w/.claude/settings.json",
    "/w/.mcp.json",
    "/w/pkg/AGENTS.md",
    "/w/.github/workflows/ci.yml",
    "/w/sub/../.claude/x",
    "/wx/a.md",
  ])("#232/AC-1 refuses a write to %s", async (path) => {
    expect(await makeAutoAnswerGuard(CWD, noChildren)("Write", { file_path: path })).toBe(
      AUTO_ANSWER_REFUSAL,
    );
  });

  it("#232/AC-1 allows a file inside the working directory, absolute or relative", async () => {
    expect(
      await makeAutoAnswerGuard(CWD, noChildren)("Write", { file_path: "/w/notes/a.md" }),
    ).toBeNull();
    expect(
      await makeAutoAnswerGuard(CWD, noChildren)("Edit", { file_path: "notes/a.md" }),
    ).toBeNull();
  });

  it("#232/AC-1 refuses a write that a symlink inside the working directory sends outside it", async () => {
    const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "answer-guard-"));
    try {
      const root = NodePath.join(base, "work");
      const outside = NodePath.join(base, "outside");
      NodeFS.mkdirSync(root);
      NodeFS.mkdirSync(outside);
      NodeFS.symlinkSync(outside, NodePath.join(root, "link"));
      NodeFS.symlinkSync(NodePath.join(outside, "missing"), NodePath.join(root, "dangling"));
      const guard = makeAutoAnswerGuard(root, noChildren);
      expect(await guard("Write", { file_path: "link/new.md" })).toBe(AUTO_ANSWER_REFUSAL);
      expect(await guard("Write", { file_path: "dangling" })).toBe(AUTO_ANSWER_REFUSAL);
      expect(await guard("Write", { file_path: "notes/new.md" })).toBeNull();
    } finally {
      NodeFS.rmSync(base, { recursive: true, force: true });
    }
  });

  it("#232/AC-1 refuses every file write when the working directory is unknown", async () => {
    expect(await makeAutoAnswerGuard(null, noChildren)("Write", { file_path: "/w/a.md" })).toBe(
      AUTO_ANSWER_REFUSAL,
    );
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
    expect(autoAnswerGuardFor(interaction("answer"), "message-2", CWD, noChildren)).toBeUndefined();
    expect(autoAnswerGuardFor(undefined, "message-1", CWD, noChildren)).toBeUndefined();
    expect(
      autoAnswerGuardFor(interaction("delegate"), "message-1", CWD, noChildren),
    ).toBeUndefined();
  });
});
