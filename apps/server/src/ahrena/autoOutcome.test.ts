// @effect-diagnostics nodeBuiltinImport:off -- A real temp directory with a symlink, which the guard reads synchronously.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import { describe, expect, it } from "vite-plus/test";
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
  AUTO_ANSWER_REFUSAL,
  autoAnswerGuardFor,
  isAutoSpecialistAction,
  makeAutoAnswerGuard,
  autoInteractionAllowsCompletion,
  autoInteractionPermitsCoordinatorWork,
} from "./autoOutcome.ts";

const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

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
    "t3_thread_read",
    "t3_thread_send",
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

  it.each(["command_execution", "file_change", "file_search", "web_search"] as const)(
    "counts a %s the coordinator's provider produced as specialist work",
    (type) => {
      const base = { ...item("task_status"), type };
      const produced =
        type === "command_execution"
          ? { input: "ls" }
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

describe("Auto answer turn guard", () => {
  // A lookup under `answer` must not become a send, reply or write, however the tool is named.
  it.each([
    ["snake case", "mcp__claude_ai_Slack__slack_send_message", {}],
    ["camel case", "mcp__github__updateIssue", {}],
    ["kebab case", "mcp__claude_ai_Notion__notion-update-page", {}],
    ["a verb outside any list", "mcp__claude_ai_Google_Drive__share_file", {}],
    ["an Ahrena forge write", "mcp__ahrena-code__comment_on_issue", {}],
    ["a relayed forge write", "mcp__ahrena-code__tool_call", { name: "pull_request_merge" }],
  ])("#232/AC-1 refuses %s and points at delegate_task", (_shape, name, input) => {
    const reason = makeAutoAnswerGuard(CWD)(name, input);
    expect(reason).toBe(AUTO_ANSWER_REFUSAL);
    expect(reason).toContain("delegate_task");
  });

  it.each([
    ["a connector read", "mcp__github__get_merge_request", {}],
    ["Ahrena coordination", "mcp__ahrena-code__delegate_task", {}],
    ["a relayed coordination tool", "mcp__ahrena-code__tool_call", { name: "task_status" }],
    ["ToolSearch", "ToolSearch", { query: "x" }],
  ])("allows %s", (_shape, name, input) => {
    expect(makeAutoAnswerGuard(CWD)(name, input)).toBeNull();
  });

  it("#232/AC-1 allows one file and refuses a second distinct file, however often it returns", () => {
    const guard = makeAutoAnswerGuard(CWD);
    expect(guard("Write", { file_path: "/w/a.md" })).toBeNull();
    expect(guard("Write", { file_path: "/w/b.md" })).toBe(AUTO_ANSWER_REFUSAL);
    expect(guard("Edit", { file_path: "/w/a.md" })).toBeNull();
    expect(guard("NotebookEdit", { notebook_path: "/w/n.ipynb" })).toBe(AUTO_ANSWER_REFUSAL);
    // A new turn gets a new guard, so its first write is allowed again.
    expect(makeAutoAnswerGuard(CWD)("Write", { file_path: "/w/b.md" })).toBeNull();
  });
});

describe("Auto answer turn guard, built-in tools", () => {
  // Bash is refused outright, even for a read; so is any built-in the guard does not list.
  it.each([
    ["Bash, even a plain read", "Bash", { command: "ls" }],
    ["a tool nobody listed", "SomethingNew", {}],
  ])("#232/AC-1 refuses %s", (_shape, name, input) => {
    const reason = makeAutoAnswerGuard(CWD)(name, input);
    expect(reason).toBe(AUTO_ANSWER_REFUSAL);
    expect(reason).toContain("delegate_task");
  });

  it("#232/AC-1 lets a read built-in run", () => {
    expect(makeAutoAnswerGuard(CWD)("Read", { file_path: "/w/a.ts" })).toBeNull();
  });

  it("#232/AC-1 keeps ahrena_thread_send to an existing specialist allowed, like delegate_task", () => {
    const guard = makeAutoAnswerGuard(CWD);
    expect(guard("mcp__ahrena-code__ahrena_thread_send", {})).toBeNull();
    expect(guard("mcp__ahrena-code__delegate_task", {})).toBeNull();
  });
});

describe("Auto answer turn guard, tool names", () => {
  // Finding 3: a write verb after the first word still makes the tool a write.
  it.each([
    "mcp__x__find_and_replace",
    "mcp__x__search_and_update",
    "mcp__x__get_or_create_page",
    "mcp__x__getOrCreate",
    "mcp__db__query",
    "mcp__web__fetch",
  ])("#232/AC-1 refuses %s", (name) => {
    expect(makeAutoAnswerGuard(CWD)(name, {})).toBe(AUTO_ANSWER_REFUSAL);
  });

  it.each(["mcp__x__list_comments", "mcp__x__get_merge_request", "mcp__x__search_messages"])(
    "#232/AC-1 lets the read %s run",
    (name) => {
      expect(makeAutoAnswerGuard(CWD)(name, {})).toBeNull();
    },
  );
});

describe("Auto answer turn guard, the one file", () => {
  // Finding 4: the single file stays inside the working directory and off agent configuration.
  it.each([
    "/etc/hosts",
    "/w/../etc/hosts",
    "../outside.md",
    "/w/.claude/settings.json",
    "/w/.mcp.json",
    "/w/CLAUDE.md",
    "/w/pkg/AGENTS.md",
    "/w/.codex/config.toml",
    "/w/.cursor/rules/a.mdc",
    "/w/.git/hooks/pre-commit",
    "/w/.github/workflows/ci.yml",
    "/w/.husky/pre-commit",
    "/w/sub/../.claude/x",
    "/wx/a.md",
  ])("#232/AC-1 refuses a write to %s", (path) => {
    expect(makeAutoAnswerGuard(CWD)("Write", { file_path: path })).toBe(AUTO_ANSWER_REFUSAL);
  });

  it("#232/AC-1 allows a file inside the working directory, absolute or relative", () => {
    expect(makeAutoAnswerGuard(CWD)("Write", { file_path: "/w/notes/a.md" })).toBeNull();
    expect(makeAutoAnswerGuard(CWD)("Edit", { file_path: "notes/a.md" })).toBeNull();
  });

  it("#232/AC-1 refuses a write to a file that runs later, such as an editor task", () => {
    expect(makeAutoAnswerGuard(CWD)("Write", { file_path: "/w/.vscode/tasks.json" })).toBe(
      AUTO_ANSWER_REFUSAL,
    );
    expect(makeAutoAnswerGuard(CWD)("Write", { file_path: "/w/sub/package.json" })).toBe(
      AUTO_ANSWER_REFUSAL,
    );
  });

  it("#232/AC-1 refuses a write that a symlink inside the working directory sends outside it", () => {
    const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "answer-guard-"));
    try {
      const root = NodePath.join(base, "work");
      const outside = NodePath.join(base, "outside");
      NodeFS.mkdirSync(root);
      NodeFS.mkdirSync(outside);
      NodeFS.symlinkSync(outside, NodePath.join(root, "link"));
      NodeFS.symlinkSync(NodePath.join(outside, "missing"), NodePath.join(root, "dangling"));
      const guard = makeAutoAnswerGuard(root);
      expect(guard("Write", { file_path: "link/new.md" })).toBe(AUTO_ANSWER_REFUSAL);
      expect(guard("Write", { file_path: "dangling" })).toBe(AUTO_ANSWER_REFUSAL);
      expect(guard("Write", { file_path: "notes/new.md" })).toBeNull();
    } finally {
      NodeFS.rmSync(base, { recursive: true, force: true });
    }
  });

  it("#232/AC-1 refuses every file write when the working directory is unknown", () => {
    expect(makeAutoAnswerGuard(null)("Write", { file_path: "/w/a.md" })).toBe(AUTO_ANSWER_REFUSAL);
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

  it("guards only the turn whose own request the runtime recorded as an answer", () => {
    expect(autoAnswerGuardFor(interaction("answer"), "message-1", CWD)).toBeTypeOf("function");
    expect(autoAnswerGuardFor(interaction("answer"), "message-2", CWD)).toBeUndefined();
    expect(autoAnswerGuardFor(undefined, "message-1", CWD)).toBeUndefined();
    expect(autoAnswerGuardFor(interaction("delegate"), "message-1", CWD)).toBeUndefined();
  });
});
