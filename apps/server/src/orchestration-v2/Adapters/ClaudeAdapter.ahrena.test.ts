import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, vi } from "vite-plus/test";
import type { SDKMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type ContextWindowDetailResult,
  ClaudeSettings,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { AUTO_SEND_REFUSAL, makeAutoAnswerGuard } from "../../ahrena/autoOutcome.ts";
import * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { type ClaudeModelCatalog } from "../../provider/ClaudeModelCatalog.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import type { ClaudeContextUsage } from "./claudeContextBreakdown.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof ClaudeSdk>()),
  resolveSettings: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(ClaudeSdk.resolveSettings).mockReset().mockResolvedValue({
    effective: {},
    provenance: {},
    sources: [],
  });
});

// IdAllocator and McpProviderSessions draw on SecureRandom, so they sit on the platform layers.
const layerClaudeAdapterTest = Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});

const CLAUDE_TEST_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
} satisfies ModelSelection;

const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

function makeClaudeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly title?: string;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: input.title ?? "Claude attachment test",
    providerInstanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: input.providerThread.id,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function makeClaudeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly attachments: ProviderAdapter.ProviderAdapterTurnInput["message"]["attachments"];
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly title?: string;
  readonly messageCreatedBy?: ProviderAdapter.ProviderAdapterTurnInput["message"]["createdBy"];
  readonly messageCreationSource?: ProviderAdapter.ProviderAdapterTurnInput["message"]["creationSource"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy;
}): ProviderAdapter.ProviderAdapterTurnInput {
  return {
    appThread: makeClaudeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  };
}

const isClaudeTurnStartError = Schema.is(ProviderAdapter.ProviderAdapterTurnStartError);

describe("ClaudeAdapter MCP query overrides", () => {
  const AHRENA_MCP_SERVERS = {
    "ahrena-code": {
      type: "http",
      url: "http://127.0.0.1:43123/mcp",
      headers: {
        Authorization: "Bearer secret-claude-token",
      },
      timeout: ClaudeAdapter.CLAUDE_AHRENA_MCP_TOOL_TIMEOUT_MS,
    },
  } as const;

  const mcpSessionFor = (
    threadId: ThreadId,
    authorizationHeader = "Bearer secret-claude-token",
  ): McpProviderSession.McpProviderSessionConfig => ({
    environmentId: EnvironmentId.make(`environment-${threadId}`),
    threadId,
    providerSessionId: `mcp-session-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader,
    browserToolsAvailable: true,
  });

  it("pre-approves only read-only ahrena-code tools in a read-only sandbox", () => {
    const threadId = ThreadId.make("thread-claude-mcp-read-only");
    const mcpSession = mcpSessionFor(threadId);
    const overrides = ClaudeAdapter.claudeMcpQueryOverrides({
      mcpSession,
      readOnlySandbox: true,
      allowedTools: [...ClaudeAdapter.CLAUDE_READ_ONLY_ALLOWED_TOOLS],
    });

    assert.deepEqual(overrides, {
      allowedTools: [
        ...ClaudeAdapter.CLAUDE_READ_ONLY_ALLOWED_TOOLS,
        ...ClaudeAdapter.CLAUDE_READ_ONLY_AHRENA_MCP_ALLOWED_TOOLS,
      ],
      mcpServers: AHRENA_MCP_SERVERS,
    });
    assert.isFalse(overrides.allowedTools?.includes(ClaudeAdapter.CLAUDE_AHRENA_MCP_TOOL_WILDCARD));
  });

  it("adds the user's servers and skill switches next to ahrena-code, and reopens when they change", () => {
    const threadId = ThreadId.make("thread-claude-user-tools");
    const mcpSession: McpProviderSession.McpProviderSessionConfig = {
      ...mcpSessionFor(threadId),
      tools: {
        servers: [
          {
            name: "supabase",
            transport: {
              type: "stdio",
              command: "npx",
              args: ["-y", "@supabase/mcp-server-supabase"],
              env: [{ name: "SUPABASE_ACCESS_TOKEN", value: "token", sensitive: true }],
            },
          },
          {
            name: "gmail",
            transport: {
              type: "http",
              url: "https://gmailmcp.googleapis.com/mcp/v1",
              headers: [],
              oauth: {
                clientId: "client-id",
                clientSecret: { value: "client-secret", sensitive: true },
              },
            },
          },
        ],
        disabledSkills: ["grill-me"],
        fingerprint: "a",
      },
    };
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: "/workspace",
      }),
    );
    const overrides = ClaudeAdapter.claudeMcpQueryOverrides({
      mcpSession,
      readOnlySandbox: false,
    });
    // A client the user registered with Google, which offers no self-registration. The SDK's
    // config type has no `oauth` yet, so the expected server is not checked against it.
    const gmail = {
      type: "http" as const,
      url: "https://gmailmcp.googleapis.com/mcp/v1",
      headers: {},
      oauth: { clientId: "client-id", clientSecret: "client-secret" },
    };
    assert.deepEqual(overrides, {
      // Its tools go through the session's approval like any other tool.
      allowedTools: [ClaudeAdapter.CLAUDE_AHRENA_MCP_TOOL_WILDCARD],
      mcpServers: {
        supabase: {
          type: "stdio",
          command: "npx",
          args: ["-y", "@supabase/mcp-server-supabase"],
          env: { SUPABASE_ACCESS_TOKEN: "token" },
        },
        gmail,
        ...AHRENA_MCP_SERVERS,
      },
      sdkSettings: { skillOverrides: { "grill-me": "off" } },
    });

    const initialKey = ClaudeAdapter.claudeEffectiveQueryPolicyKey(queryPolicy, overrides);
    const clearedKey = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: { ...mcpSession, tools: { servers: [], disabledSkills: [], fingerprint: "" } },
        readOnlySandbox: false,
      }),
    );
    assert.notEqual(clearedKey, initialKey);
  });
});

describe("ClaudeAdapter cd-before-git guard", () => {
  const preToolUse = (toolName: string, toolInput: unknown) => {
    const opened = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
      },
      nativeThreadId: "native-thread-cd-git",
      resume: false,
      cwd: "/workspace",
      agentFeedback: "off",
      environment: {},
    });
    const matchers = opened.hooks?.PreToolUse ?? [];
    return Promise.all(
      matchers
        .filter((matcher) => matcher.matcher === undefined || matcher.matcher === toolName)
        .flatMap((matcher) =>
          matcher.hooks.map((hook) =>
            hook(
              {
                hook_event_name: "PreToolUse",
                tool_name: toolName,
                tool_input: toolInput,
                tool_use_id: "toolu-1",
                agent_id: "agent-1",
                session_id: "native-thread-cd-git",
                transcript_path: "/transcript.jsonl",
                cwd: "/workspace",
              },
              "toolu-1",
              { signal: new AbortController().signal },
            ),
          ),
        ),
    );
  };

  it("denies a Bash cd followed by git, naming git -C, without changing permissions", async () => {
    const [output] = await preToolUse("Bash", { command: "cd /work/repo && git status" });
    assert.deepEqual(Object.keys(output ?? {}), ["hookSpecificOutput"]);
    const specific = (output as { hookSpecificOutput: Record<string, string> }).hookSpecificOutput;
    assert.equal(specific.hookEventName, "PreToolUse");
    assert.equal(specific.permissionDecision, "deny");
    assert.include(specific.permissionDecisionReason, "git -C /work/repo");
  });

  it("leaves other Bash commands and other tools untouched", async () => {
    assert.deepEqual(await preToolUse("Bash", { command: "git -C /work/repo status" }), [{}]);
    assert.deepEqual(await preToolUse("Bash", { command: "cd /work/repo && ls" }), [{}]);
    assert.deepEqual(await preToolUse("Bash", {}), [{}]);
    assert.deepEqual(await preToolUse("Read", { command: "cd /a && git status" }), []);
  });
});

describe("ClaudeAdapter Auto answer turn guard", () => {
  // The hook runs in every permission mode, so it is where a send is refused.
  const preToolUse = (
    toolName: string,
    toolInput: unknown,
    guarded: boolean,
    guardOptions: Parameters<typeof makeAutoAnswerGuard>[2] = {},
  ) => {
    const opened = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
      },
      nativeThreadId: "native-thread-answer-guard",
      resume: false,
      cwd: "/workspace",
      agentFeedback: "off",
      environment: {},
      permissionMode: "bypassPermissions",
      ...(guarded
        ? { autoAnswerGuard: makeAutoAnswerGuard("/workspace", async () => false, guardOptions) }
        : {}),
    });
    return Promise.all(
      (opened.hooks?.PreToolUse ?? [])
        .filter((matcher) => matcher.matcher === undefined)
        .flatMap((matcher) =>
          matcher.hooks.map((hook) =>
            hook(
              {
                hook_event_name: "PreToolUse",
                tool_name: toolName,
                tool_input: toolInput,
                tool_use_id: "toolu-1",
                session_id: "native-thread-answer-guard",
                transcript_path: "/transcript.jsonl",
                cwd: "/workspace",
              },
              "toolu-1",
              { signal: new AbortController().signal },
            ),
          ),
        ),
    );
  };

  it("#601/AC-2 rewrites an approved send to the stored draft, deciding no permission", async () => {
    const [rewritten] = await preToolUse(
      "mcp__claude_ai_Slack__slack_send_message",
      { channel_id: "C1", message: "retyped", blocks: [] },
      true,
      { sendDraft: { id: "reply#1", text: "the stored draft" } },
    );
    assert.deepEqual(rewritten, {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { channel_id: "C1", message: "the stored draft" },
        additionalContext:
          "The runtime sent the approved draft's stored text, not the text in your call. Left out of the call because the draft does not hold them: blocks. Tell the user if any of it mattered.",
      },
    });
  });

  it("#232/AC-2 denies a connector send before it runs with the send refusal, and leaves reads alone", async () => {
    const [denied] = await preToolUse("mcp__claude_ai_Slack__slack_send_message", {}, true);
    assert.deepEqual(denied, {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: AUTO_SEND_REFUSAL,
      },
    });
    assert.deepEqual(await preToolUse("mcp__claude_ai_Gmail__get_thread", {}, true), [{}]);
    assert.deepEqual(await preToolUse("mcp__claude_ai_Slack__slack_send_message", {}, false), []);
  });
});

describe("ClaudeAdapter Auto guard deadline", () => {
  const HOLD = {
    toolName: "Bash",
    toolInput: { command: "make" },
    fingerprint: "fingerprint",
    kind: "action",
    description: "Run the command:\nmake",
  } as const;

  type Guard = NonNullable<
    Parameters<typeof ClaudeAdapter.makeClaudeQueryOptions>[0]["autoAnswerGuard"]
  >;
  type Ask = NonNullable<Parameters<typeof ClaudeAdapter.makeClaudeQueryOptions>[0]["askAutoHold"]>;

  const stalled = <A>() => new Promise<A>(() => undefined);

  // Runs the guard's hook as Claude would, on fake time.
  const openGuard = (guard: Guard, askAutoHold?: Ask) => {
    const stalls: Array<string> = [];
    const opened = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
      },
      nativeThreadId: "native-thread-guard-deadline",
      resume: false,
      cwd: "/workspace",
      agentFeedback: "off",
      environment: {},
      permissionMode: "bypassPermissions",
      autoAnswerGuard: guard,
      onAutoGuardStall: ({ toolUseId }) => stalls.push(toolUseId),
      ...(askAutoHold === undefined ? {} : { askAutoHold }),
    });
    const [matcher] = (opened.hooks?.PreToolUse ?? []).filter((m) => m.matcher === undefined);
    const call = (toolUseId: string) => {
      const settled: { output?: unknown } = {};
      void matcher!.hooks[0]!(
        {
          hook_event_name: "PreToolUse",
          tool_name: HOLD.toolName,
          tool_input: HOLD.toolInput,
          tool_use_id: toolUseId,
          session_id: "native-thread-guard-deadline",
          transcript_path: "/transcript.jsonl",
          cwd: "/workspace",
        },
        toolUseId,
        { signal: new AbortController().signal },
      ).then((output) => {
        settled.output = output;
      });
      return settled;
    };
    return { call, stalls };
  };

  const decisionOf = (settled: { output?: unknown }) =>
    (settled.output as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)
      ?.hookSpecificOutput?.permissionDecision;

  const withFakeTimers = async (run: () => Promise<void>) => {
    vi.useFakeTimers();
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  };

  it("#845/AC-1 refuses a call whose guard read stalls, within a minute", () =>
    withFakeTimers(async () => {
      const { call, stalls } = openGuard(() => stalled());
      const settled = call("toolu-1");
      await vi.advanceTimersByTimeAsync(60_000);
      assert.equal(decisionOf(settled), "deny");
      assert.deepEqual(stalls, ["toolu-1"]);
    }));

  it("#845/AC-1 does not cut short a pending card, nor a call queued behind it", () =>
    withFakeTimers(async () => {
      let answer = () => {};
      const card = new Promise<undefined>((resolve) => {
        answer = () => resolve(undefined);
      });
      let asking: Promise<unknown> = Promise.resolve();
      const { call, stalls } = openGuard(
        (_toolName, _toolInput, askPerson) => {
          const answered = asking.then(async () => {
            await askPerson?.(HOLD);
            return null;
          });
          asking = answered;
          return answered;
        },
        () => card,
      );
      const first = call("toolu-1");
      const queued = call("toolu-2");
      await vi.advanceTimersByTimeAsync(3_600_000);
      assert.deepEqual([first.output, queued.output], [undefined, undefined]);
      answer();
      await vi.advanceTimersByTimeAsync(0);
      assert.deepEqual([first.output, queued.output], [{}, {}]);
      assert.deepEqual(stalls, []);
    }));

  it("#845/AC-1 refuses a call whose read stalls after the card was answered", () =>
    withFakeTimers(async () => {
      const { call } = openGuard(
        async (_toolName, _toolInput, askPerson) => {
          await askPerson?.(HOLD);
          return stalled();
        },
        async () => undefined,
      );
      const settled = call("toolu-1");
      await vi.advanceTimersByTimeAsync(60_000);
      assert.equal(decisionOf(settled), "deny");
    }));

  it("#845/AC-1 raises no card for a call it already refused", () =>
    withFakeTimers(async () => {
      let asked = 0;
      let resume = () => {};
      const read = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const { call } = openGuard(
        async (_toolName, _toolInput, askPerson) => {
          await read;
          await askPerson?.(HOLD);
          return null;
        },
        async () => {
          asked += 1;
          return undefined;
        },
      );
      const settled = call("toolu-1");
      await vi.advanceTimersByTimeAsync(60_000);
      resume();
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(decisionOf(settled), "deny");
      assert.equal(asked, 0);
    }));
});

describe("ClaudeAdapter native subagent approvals", () => {
  it.effect(
    "#333/AC-2 records a native subagent's command approval on the thread whose run it belongs to, under full-access",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-native-subagent-approval-",
        });
        let openedOptions: ClaudeAdapter.ClaudeAgentSdkQueryOptions | undefined;
        const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-native-subagent-approval"),
            open: (input) =>
              Effect.sync(() => {
                openedOptions = input.options;
                return {
                  messages: Stream.never,
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            forkSession: () => Effect.die("unused"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace",
        });
        const threadId = ThreadId.make("thread-claude-native-subagent-approval");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-claude-native-subagent-approval",
          ),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-native-subagent-approval"),
            text: "Run node.",
            attachments: [],
            runtimePolicy,
          }),
        );
        assert.equal(openedOptions?.permissionMode, "bypassPermissions");
        const canUseTool = openedOptions?.canUseTool;
        assert.isFunction(canUseTool);

        const requestEvent = yield* runtime.events.pipe(
          Stream.takeUntil(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
          ),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const command = { command: "node -e 'console.log(42)'" };
        const decision = yield* Effect.promise(() =>
          canUseTool!("Bash", command, {
            signal: new AbortController().signal,
            toolUseID: "tool-bash-native-subagent",
            requestId: "request-bash-native-subagent",
            // The id Claude Code gives a native subagent's own tool call.
            agentID: "native-subagent-1",
            decisionReason: "Command changes directory before running a version-control command",
          }),
        ).pipe(Effect.forkScoped);
        const first = yield* Effect.raceFirst(
          Fiber.join(requestEvent).pipe(
            Effect.map((event) => ({ type: "request", event }) as const),
          ),
          Fiber.join(decision).pipe(
            Effect.map((result) => ({ type: "decision", result }) as const),
          ),
        );
        assert.equal(first.type, "request", "the command ran without asking");
        if (first.type !== "request") return;
        const event = first.event.find((event) => event.type === "runtime_request.updated");
        assert.equal(event?.runtimeRequest.kind, "command");
        const approval = first.event.findLast((event) => event.type === "turn_item.updated");
        assert.equal(
          approval?.turnItem.type === "approval_request" ? approval.turnItem.prompt : undefined,
          command.command,
        );

        yield* runtime.respondToRuntimeRequest({
          requestId: event!.runtimeRequest.id,
          decision: "accept",
        });
        assert.equal((yield* Fiber.join(decision))?.behavior, "allow");
      }).pipe(Effect.provide(layerClaudeAdapterTest)),
  );
});

describe("ClaudeAdapter recovery delivery guard", () => {
  it.effect.each([
    "missing",
    "account_changed",
    "bucket_changed",
    "expired",
    "stopped",
    "confirmed",
    "cold_boot",
    "deadline_expired",
    "slow_live_probe",
    "slow_revalidation",
  ] as const)("checks live Query recovery controls before offer: %s", (scenario) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const log: Array<string> = [];
      const instanceId = ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID;
      const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
        instanceId,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-gate-" }),
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        installationGate: ProviderInstallationGate.ProviderInstallationGate.of({
          execute: (gatedInstanceId, effect) =>
            Effect.sync(() => log.push(`enter ${gatedInstanceId}`)).pipe(
              Effect.andThen(effect),
              Effect.ensuring(Effect.sync(() => log.push("exit"))),
            ),
          update: () => Effect.die("unused"),
          setInstallationResolver: () => Effect.void,
        }),
        queryRunner: {
          allocateSessionId: Effect.succeed("native-thread-claude-gate"),
          open: (input) =>
            Effect.gen(function* () {
              log.push("open query");
              if (scenario === "cold_boot") yield* TestClock.adjust("6 seconds");
              if (input.onStartupPhase !== undefined) yield* input.onStartupPhase("mcp");
              return {
                ...(scenario === "missing"
                  ? {}
                  : {
                      verifyRecoveryEligibility: (
                        selection: Parameters<
                          NonNullable<
                            ClaudeAdapter.ClaudeAgentSdkQuerySession["verifyRecoveryEligibility"]
                          >
                        >[0],
                      ) =>
                        Effect.gen(function* () {
                          const checkedAt = DateTime.toEpochMillis(yield* DateTime.now);
                          if (scenario === "slow_live_probe") yield* TestClock.adjust("6 seconds");
                          return {
                            status: "confirmed" as const,
                            source: "provider_controls" as const,
                            instanceId: selection.instanceId,
                            model: selection.model,
                            accountId:
                              scenario === "account_changed" ? "changed" : "synthetic-account",
                            quotaBucket:
                              scenario === "bucket_changed" ? "changed" : "synthetic-bucket",
                            expiresAtMs: scenario === "expired" ? 0 : checkedAt + 5_000,
                            billingMode: "subscription_only" as const,
                          };
                        }),
                    }),
                messages: Stream.never,
                offer: () =>
                  Effect.sync(() => {
                    log.push("offered");
                  }),
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              } satisfies ClaudeAdapter.ClaudeAgentSdkQuerySession;
            }),
          forkSession: () => Effect.die("unused"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-gate-cwd-" }),
      });
      const threadId = ThreadId.make("thread-claude-gate");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-gate"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      assert.deepStrictEqual(log, []);
      // No CLI runs until a turn launches one, and turn start publishes this record.
      assert.equal(runtime.providerSession.startupPhase, "launch");

      const input = makeClaudeTestTurnInput({
        threadId,
        providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("attempt-recovery-guard"),
        text: "Hello",
        attachments: [],
        runtimePolicy,
      });
      const result = yield* runtime
        .startTurn({
          ...input,
          recoveryEligibility: {
            accountId: "synthetic-account",
            quotaBucket: "synthetic-bucket",
            deadlineAtMs:
              scenario === "deadline_expired"
                ? 0
                : DateTime.toEpochMillis(yield* DateTime.now) + 120_000,
            revalidate: () =>
              scenario === "slow_revalidation"
                ? TestClock.adjust("6 seconds").pipe(Effect.as(true))
                : Effect.succeed(scenario !== "stopped"),
          },
        })
        .pipe(Effect.result);
      assert.equal(
        result._tag,
        scenario === "confirmed" || scenario === "cold_boot" ? "Success" : "Failure",
      );
      assert.equal(log.includes("offered"), scenario === "confirmed" || scenario === "cold_boot");
      if (result._tag === "Failure") {
        assert.isTrue(isClaudeTurnStartError(result.failure));
        if (isClaudeTurnStartError(result.failure))
          assert.isTrue(result.failure.refusedBeforePrompt);
      }
    }).pipe(Effect.provide(layerClaudeAdapterTest)),
  );
});

describe("ClaudeAdapter background wake turns", () => {
  const WAKE_NATIVE_SESSION = "native-thread-claude-wake";

  function claudeSdkFrame(frame: unknown): SDKMessage {
    if (
      typeof frame !== "object" ||
      frame === null ||
      typeof Reflect.get(frame, "type") !== "string"
    ) {
      throw new Error("Frame is not a Claude Agent SDK message.");
    }
    return frame as SDKMessage;
  }

  const makeResultFrame = (input: {
    readonly uuid: string;
    readonly result: string;
    readonly numTurns?: number;
    readonly origin?: { readonly kind: "task-notification" };
    readonly subtype?: string;
    readonly isError?: boolean;
    readonly errors?: ReadonlyArray<string>;
    readonly apiErrorStatus?: number;
    // null omits the field, as the CLI does on a zero-turn result.
    readonly terminalReason?: SDKResultMessage["terminal_reason"] | null;
    readonly usage?: {
      readonly input_tokens: number;
      readonly output_tokens: number;
      readonly cache_creation_input_tokens: number;
      readonly cache_read_input_tokens: number;
    };
    readonly modelUsage?: SDKResultMessage["modelUsage"];
  }) =>
    claudeSdkFrame({
      type: "result",
      subtype: input.subtype ?? "success",
      duration_ms: 10,
      duration_api_ms: 10,
      is_error: input.isError ?? false,
      num_turns: input.numTurns ?? 1,
      result: input.result,
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: input.usage ?? {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: input.modelUsage ?? {},
      permission_denials: [],
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      ...(input.errors === undefined ? {} : { errors: input.errors }),
      ...(input.apiErrorStatus === undefined ? {} : { api_error_status: input.apiErrorStatus }),
      ...(input.terminalReason === null
        ? {}
        : { terminal_reason: input.terminalReason ?? "completed" }),
    });

  // Harnesses notify after every recorded event, continuation, or prompt, so a
  // wait re-checks exactly when the state it reads changes. Subscribing before
  // the first check means a change that lands in between is not lost.
  const makeChangeSignal = Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>();
    const until = (predicate: () => boolean): Effect.Effect<void> =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          while (!predicate()) yield* PubSub.take(subscription);
        }),
      );
    return { notify: PubSub.publish(changes, undefined), until };
  });

  // Fixed quiet windows for asserting that nothing happens after input the
  // harness cannot observe being handled (a shut-down query, a replaced process).

  const makeWakeHarnessWithOptions = (options?: {
    readonly close?: (sdkMessages: Queue.Queue<SDKMessage>) => Effect.Effect<void>;
    readonly interrupt?: Effect.Effect<void, ClaudeAdapter.ClaudeAgentSdkQueryRunnerError>;
    readonly setPermissionMode?: ClaudeAdapter.ClaudeAgentSdkQuerySession["setPermissionMode"];
    readonly setModel?: (
      model: string,
      offerAndWait: (message: SDKMessage) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly renameSession?: ClaudeAdapter.ClaudeAgentSdkQuerySession["renameSession"];
    readonly applyFlagSettings?: ClaudeAdapter.ClaudeAgentSdkQuerySession["applyFlagSettings"];
    readonly stopTask?: (
      taskId: string,
    ) => Effect.Effect<void, ClaudeAdapter.ClaudeAgentSdkQueryRunnerError>;
    readonly backgroundTasks?: (
      toolUseId: string,
    ) => Effect.Effect<boolean, ClaudeAdapter.ClaudeAgentSdkQueryRunnerError>;
    readonly mcp?: Pick<
      ClaudeAdapter.ClaudeAgentSdkQuerySession,
      "mcpServerStatus" | "readMcpResource" | "callMcpTool"
    > &
      Partial<Pick<ClaudeAdapter.ClaudeAgentSdkQuerySession, "listPermissionRules">>;
    readonly getContextUsage?: ClaudeAdapter.ClaudeAgentSdkQuerySession["getContextUsage"];
    readonly contextWindowDetails?: ProviderAdapter.ProviderAdapterContextWindowDetailSink;
    readonly environment?: NodeJS.ProcessEnv;
    readonly onSessionInit?: (cwd: string) => Effect.Effect<void>;
    readonly subagentLaunchToolUseId?: string;
    readonly subagentModel?: string;
    readonly nativeSessionId?: string;
    readonly settings?: ClaudeSettings;
    readonly modelCatalog?: Effect.Effect<ClaudeModelCatalog>;
    readonly freshQueueOnReopen?: boolean;
    readonly forkSession?: ClaudeAdapter.ClaudeAgentSdkQueryRunnerShape["forkSession"];
    readonly allocateSessionId?: Effect.Effect<string>;
    readonly offer?: (message: SDKUserMessage) => Effect.Effect<void>;
    readonly promptSuggestions?: boolean;
    readonly routeModelCatalog?: ClaudeAdapter.ClaudeAdapterOptions["routeModelCatalog"];
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-wake-",
      });
      const sdkMessages = yield* Queue.unbounded<SDKMessage>();
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const processedMessages = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
      const offerAndWait = Effect.fnUntraced(function* (
        message: SDKMessage,
        offered?: Deferred.Deferred<void>,
      ) {
        const processed = yield* Deferred.make<void>();
        processedMessages.set(message, processed);
        yield* Queue.offer(processQueues.at(-1) ?? sdkMessages, message);
        if (offered !== undefined) yield* Deferred.succeed(offered, undefined);
        yield* Deferred.await(processed);
      });
      const changes = yield* makeChangeSignal;
      const offeredMessages: Array<SDKUserMessage> = [];
      const permissionModeChanges: Array<string> = [];
      const renameCalls: Array<string> = [];
      const liveSelectionChanges: Array<unknown> = [];
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const continuationReceipts =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const terminalReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }>
        >();
      const subagentReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "subagent.updated" }>
        >();
      const systemNoticeReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn_item.updated" }>
        >();
      const runtimeRequestReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "runtime_request.updated" }>
        >();
      const planReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "plan.updated" }>
        >();
      const providerThreadReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "provider_thread.updated" }>
        >();
      let openedOptions: ClaudeAdapter.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
        instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: options?.settings ?? DEFAULT_CLAUDE_SETTINGS,
        ...(options?.modelCatalog === undefined ? {} : { modelCatalog: options.modelCatalog }),
        environment: options?.environment ?? {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        ...(options?.onSessionInit ? { onSessionInit: options.onSessionInit } : {}),
        ...(options?.routeModelCatalog ? { routeModelCatalog: options.routeModelCatalog } : {}),
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(
              Effect.andThen(Queue.offer(continuationReceipts, request)),
              Effect.andThen(changes.notify),
            ),
        },
        queryRunner: {
          allocateSessionId:
            options?.allocateSessionId ??
            Effect.succeed(options?.nativeSessionId ?? WAKE_NATIVE_SESSION),
          open: (input) =>
            Effect.gen(function* () {
              openedOptions = input.options;
              const processMessages =
                options?.freshQueueOnReopen === true && processQueues.length > 0
                  ? yield* Queue.unbounded<SDKMessage>()
                  : sdkMessages;
              const messages = Stream.fromQueue(processMessages).pipe(
                Stream.flatMap((message) =>
                  Stream.make(message).pipe(
                    Stream.concat(
                      Stream.fromEffect(
                        Effect.suspend(() => {
                          const processed = processedMessages.get(message);
                          return processed === undefined
                            ? Effect.void
                            : Deferred.succeed(processed, undefined);
                        }),
                      ).pipe(Stream.drain),
                    ),
                  ),
                ),
              );
              if (options?.freshQueueOnReopen === true && processQueues.length > 0) {
                processQueues.push(processMessages);
                return {
                  messages,
                  offer: (message: SDKUserMessage) =>
                    Effect.sync(() => {
                      offeredMessages.push(message);
                    }).pipe(Effect.andThen(changes.notify)),
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: (mode) =>
                    Effect.sync(() => {
                      permissionModeChanges.push(mode);
                    }).pipe(
                      Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void),
                    ),
                  renameSession: (title) =>
                    Effect.sync(() => {
                      renameCalls.push(title);
                    }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                  backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                  mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  stopTask: options?.stopTask ?? (() => Effect.void),
                  interrupt: Effect.void,
                  close: Queue.shutdown(processMessages),
                };
              }
              processQueues.push(sdkMessages);
              return {
                messages,
                offer: (message) =>
                  Effect.sync(() => {
                    offeredMessages.push(message);
                  }).pipe(
                    Effect.andThen(changes.notify),
                    Effect.andThen(options?.offer?.(message) ?? Effect.void),
                  ),
                setModel: (model) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push({ model });
                  }).pipe(
                    Effect.andThen(() => options?.setModel?.(model, offerAndWait) ?? Effect.void),
                  ),
                applyFlagSettings: (settings) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push(settings);
                  }).pipe(
                    Effect.andThen(() => options?.applyFlagSettings?.(settings) ?? Effect.void),
                  ),
                setPermissionMode: (mode) =>
                  Effect.sync(() => {
                    permissionModeChanges.push(mode);
                  }).pipe(Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void)),
                renameSession: (title) =>
                  Effect.sync(() => {
                    renameCalls.push(title);
                  }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                ...(options?.getContextUsage === undefined
                  ? {}
                  : { getContextUsage: options.getContextUsage }),
                backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                readMcpResource:
                  options?.mcp?.readMcpResource ??
                  (() => Effect.die("unexpected MCP resource read")),
                callMcpTool:
                  options?.mcp?.callMcpTool ?? (() => Effect.die("unexpected MCP tool call")),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: options?.mcp?.listPermissionRules ?? Effect.succeed([]),
                stopTask: options?.stopTask ?? (() => Effect.void),
                interrupt: options?.interrupt ?? Effect.void,
                close: options?.close?.(sdkMessages) ?? Effect.void,
              };
            }),
          forkSession: options?.forkSession ?? (() => Effect.die("unused forkSession")),
          subagentLaunchToolUseId: () => Effect.succeed(options?.subagentLaunchToolUseId ?? null),
          subagentModel: () => Effect.succeed(options?.subagentModel ?? null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-wake");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        promptSuggestions: Effect.succeed(options?.promptSuggestions === true),
        ...(options?.contextWindowDetails === undefined
          ? {}
          : { contextWindowDetails: options.contextWindowDetails }),
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "subagent.updated") {
              yield* Queue.offer(subagentReceipts, event);
            }
            if (event.type === "turn.terminal") {
              yield* Queue.offer(terminalReceipts, event);
            }
            if (event.type === "runtime_request.updated") {
              yield* Queue.offer(runtimeRequestReceipts, event);
            }
            if (event.type === "plan.updated") {
              yield* Queue.offer(planReceipts, event);
            }
            if (event.type === "provider_thread.updated") {
              yield* Queue.offer(providerThreadReceipts, event);
            }
            if (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") {
              yield* Queue.offer(systemNoticeReceipts, event);
            }
            yield* changes.notify;
          }),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        throw new Error("Claude adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      return {
        adapter,
        attachmentsDir,
        runtime,
        providerThread,
        threadId,
        sdkMessages,
        processQueues,
        offerAndWait,
        offeredMessages,
        promptUuid: (index: number) => {
          const uuid = offeredMessages[index]?.uuid;
          if (uuid === undefined) throw new Error(`No prompt offered at index ${index}.`);
          return uuid;
        },
        permissionModeChanges,
        renameCalls,
        liveSelectionChanges,
        continuationRequests,
        continuationReceipts,
        events,
        terminalReceipts,
        subagentReceipts,
        systemNoticeReceipts,
        runtimeRequestReceipts,
        planReceipts,
        providerThreadReceipts,
        getOpenedOptions: () => openedOptions,
        terminalEvents,
        hasPendingBackgroundWork,
        until: changes.until,
        awaitTerminal: (count: number) => changes.until(() => terminalEvents().length >= count),
        awaitContinuation: (count: number) =>
          changes.until(() => continuationRequests.length >= count),
      };
    });

  // Default display sends the first pre-tool thinking block empty; a blank update is never promoted.

  const usageStreamFrame = (event: unknown, parentToolUseId: string | null = null) =>
    claudeSdkFrame({
      type: "stream_event",
      event,
      parent_tool_use_id: parentToolUseId,
      session_id: WAKE_NATIVE_SESSION,
      uuid: "usage-stream-frame",
    });

  const reportedContextTokens = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) =>
    events.flatMap((event) =>
      event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
        ? [event.providerTurn.tokenUsage.usedTokens]
        : [],
    );

  const CONTEXT_SUMMARY = {
    maxTokens: 200_000,
    isAutoCompactEnabled: true,
    autoCompactThreshold: 167_000,
    memoryFiles: [{ path: "/home/dev/project/CLAUDE.md", type: "Project", tokens: 2_500 }],
    mcpTools: [],
    agents: [],
    categories: [
      { name: "Messages", color: "x", id: "messages", kind: "used", tokens: 20_000 },
      { name: "Memory files", color: "x", id: "memory_files", kind: "used", tokens: 2_500 },
      { name: "Free space", color: "x", id: "free_space", kind: "free", tokens: 150_000 },
    ],
  } satisfies ClaudeContextUsage;

  const breakdownUsages = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) =>
    events.flatMap((event) =>
      event.type === "provider_turn.updated" &&
      event.providerTurn.tokenUsage?.contextBreakdown !== undefined
        ? [event.providerTurn.tokenUsage]
        : [],
    );

  const contextBreakdownTurn = Effect.fnUntraced(function* (
    harness: Effect.Success<ReturnType<typeof makeWakeHarnessWithOptions>>,
    frames: ReadonlyArray<SDKMessage>,
    ordinal = 1,
    modelSelection?: ModelSelection,
  ) {
    yield* harness.runtime.startTurn(
      makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make(`attempt-context-breakdown-${ordinal}`),
        providerTurnOrdinal: ordinal,
        text: "Continue.",
        attachments: [],
        ...(modelSelection === undefined ? {} : { modelSelection }),
      }),
    );
    for (const frame of frames) yield* Queue.offer(harness.sdkMessages, frame);
    return yield* Queue.take(harness.terminalReceipts);
  });

  const contextBreakdownLayer = layerClaudeAdapterTest;

  const withWarnings = <A, E, R>(body: (warnings: Array<string>) => Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const warnings: Array<string> = [];
      return body(warnings).pipe(
        Effect.provide(
          Logger.layer(
            [
              Logger.make(({ logLevel, message }) => {
                if (logLevel === "Warn") warnings.push(JSON.stringify(message));
              }),
            ],
            { mergeWithExisting: false },
          ),
        ),
      );
    });

  const turnUsageFrames = (resultUuid: string) => [
    usageStreamFrame({
      type: "message_start",
      message: { id: "msg_native", usage: { input_tokens: 10, output_tokens: 1 } },
    }),
    makeResultFrame({ uuid: resultUuid, result: "Done." }),
  ];

  it.effect("#291/AC-1 carries a full breakdown from one summary read when the turn ends", () =>
    Effect.gen(function* () {
      const reads: Array<"summary" | "full"> = [];
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: (detail) =>
          Effect.sync(() => {
            reads.push(detail);
            return CONTEXT_SUMMARY;
          }),
      });
      const terminal = yield* contextBreakdownTurn(
        harness,
        turnUsageFrames("00000000-0000-4000-8000-000000000691"),
      );
      assert.equal(terminal.status, "completed");
      assert.deepEqual(reads, ["summary"]);
      const [usage, ...rest] = breakdownUsages(harness.events);
      assert.lengthOf(rest, 0);
      assert.equal(usage?.contextBreakdown?.coverage, "full");
      assert.equal(usage?.autoCompactThreshold, 167_000);
      assert.equal(usage?.usedTokens, 22_500);
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect(
    "#291/AC-2 refreshes the breakdown from one summary when the turn that compacted ends",
    () =>
      Effect.gen(function* () {
        const reads: Array<"summary" | "full"> = [];
        const harness = yield* makeWakeHarnessWithOptions({
          getContextUsage: (detail) =>
            Effect.sync(() => {
              reads.push(detail);
              return CONTEXT_SUMMARY;
            }),
        });
        yield* contextBreakdownTurn(harness, [
          ...turnUsageFrames("00000000-0000-4000-8000-000000000692").slice(0, 1),
          claudeSdkFrame({
            type: "system",
            subtype: "compact_boundary",
            compact_metadata: { trigger: "auto", pre_tokens: 1_075, post_tokens: 400 },
            uuid: "00000000-0000-4000-8000-000000000693",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000694", result: "Done." }),
        ]);
        assert.deepEqual(reads, ["summary"]);
        const [usage, ...rest] = breakdownUsages(harness.events);
        assert.lengthOf(rest, 0);
        assert.equal(usage?.usedTokens, 22_500);
        assert.equal(usage?.contextBreakdown?.coverage, "full");
      }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#291/AC-1 reads no summary for an interrupted turn", () =>
    Effect.gen(function* () {
      let reads = 0;
      const stopRequested = yield* Deferred.make<void>();
      const harness = yield* makeWakeHarnessWithOptions({
        interrupt: Deferred.succeed(stopRequested, undefined),
        getContextUsage: () =>
          Effect.sync(() => {
            reads += 1;
            return CONTEXT_SUMMARY;
          }),
      });
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-context-breakdown-interrupted"),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(turnUsageFrames("00000000-0000-4000-8000-000000000697")[0]!);
      // The stop waits for the CLI to close; its result frame lands while the turn is flagged.
      yield* Effect.forkScoped(
        harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: ClaudeAdapter.CLAUDE_PROVIDER,
            nativeTurnId: "turn:attempt-context-breakdown-interrupted",
          }),
        }),
      );
      yield* Deferred.await(stopRequested);
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000698", result: "Stopped." }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "interrupted");
      assert.equal(reads, 0);
      assert.lengthOf(breakdownUsages(harness.events), 0);
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  const usagesOfOrdinal = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
    ordinal: number,
  ) =>
    events.flatMap((event) =>
      event.type === "provider_turn.updated" &&
      event.providerTurn.ordinal === ordinal &&
      event.providerTurn.tokenUsage !== undefined
        ? [event.providerTurn.tokenUsage]
        : [],
    );

  const startStreamingTurn = Effect.fnUntraced(function* (
    harness: Effect.Success<ReturnType<typeof makeWakeHarnessWithOptions>>,
    ordinal: number,
    modelSelection?: ModelSelection,
  ) {
    const attemptId = RunAttemptId.make(`attempt-context-breakdown-${ordinal}`);
    const input = makeClaudeTestTurnInput({
      threadId: harness.threadId,
      providerThread: harness.providerThread,
      now: yield* DateTime.now,
      attemptId,
      providerTurnOrdinal: ordinal,
      text: "Again.",
      attachments: [],
      ...(modelSelection === undefined ? {} : { modelSelection }),
    });
    yield* harness.runtime.startTurn(input);
    yield* harness.offerAndWait(
      usageStreamFrame({
        type: "message_start",
        message: { id: `msg_native_${ordinal}`, usage: { input_tokens: 30, output_tokens: 1 } },
      }),
    );
    return { input, attemptId };
  });

  it.effect("#328/AC-1 keeps the last breakdown on every usage report of the next turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: () => Effect.succeed(CONTEXT_SUMMARY),
      });
      yield* contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000801"));
      const [reported] = breakdownUsages(harness.events);
      assert.equal(reported?.contextBreakdown?.coverage, "full");
      yield* startStreamingTurn(harness, 2);
      yield* harness.until(() => usagesOfOrdinal(harness.events, 2).length > 0);
      for (const usage of usagesOfOrdinal(harness.events, 2)) {
        assert.deepEqual(usage.contextBreakdown, reported?.contextBreakdown);
      }
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#328/AC-1 drops the kept breakdown when the context window size changes", () =>
    Effect.gen(function* () {
      let summary: ClaudeContextUsage = CONTEXT_SUMMARY;
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: () => Effect.sync(() => summary),
      });
      const modelSelection = {
        instanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
        model: "gateway-model",
      } satisfies ModelSelection;
      yield* contextBreakdownTurn(
        harness,
        turnUsageFrames("00000000-0000-4000-8000-000000000809"),
        1,
        modelSelection,
      );
      const [reported] = breakdownUsages(harness.events);
      assert.equal(reported?.contextBreakdown?.coverage, "full");
      assert.isNull(reported?.maxTokens);
      summary = { ...CONTEXT_SUMMARY, categories: [] };
      yield* startStreamingTurn(harness, 2, modelSelection);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000810",
          result: "Done.",
          modelUsage: {
            "gateway-model": {
              inputTokens: 30,
              outputTokens: 1,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              webSearchRequests: 0,
              costUSD: 0,
              contextWindow: 1_048_576,
              maxOutputTokens: 32_000,
            },
          },
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      yield* startStreamingTurn(harness, 3, modelSelection);
      yield* harness.until(() => usagesOfOrdinal(harness.events, 3).length > 0);
      for (const usage of usagesOfOrdinal(harness.events, 3)) {
        assert.equal(usage.maxTokens, 1_048_576);
        assert.isUndefined(usage.contextBreakdown);
      }
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#328/AC-1 replaces the kept breakdown when a newer one is read", () =>
    Effect.gen(function* () {
      let summary: ClaudeContextUsage = CONTEXT_SUMMARY;
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: () => Effect.sync(() => summary),
      });
      yield* contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000802"));
      const [first] = breakdownUsages(harness.events);
      summary = {
        ...CONTEXT_SUMMARY,
        categories: [
          { name: "Messages", color: "x", id: "messages", kind: "used", tokens: 40_000 },
          { name: "Free space", color: "x", id: "free_space", kind: "free", tokens: 130_000 },
        ],
      };
      yield* startStreamingTurn(harness, 2);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000803", result: "Done." }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const turnEnd = breakdownUsages(harness.events).filter((usage) => usage !== first);
      const newest = turnEnd.at(-1);
      assert.notDeepEqual(newest?.contextBreakdown, first?.contextBreakdown);
      yield* startStreamingTurn(harness, 3);
      yield* harness.until(() => usagesOfOrdinal(harness.events, 3).length > 0);
      for (const usage of usagesOfOrdinal(harness.events, 3)) {
        assert.deepEqual(usage.contextBreakdown, newest?.contextBreakdown);
      }
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#328/AC-2 keeps the last breakdown on a turn that ends interrupted", () =>
    Effect.gen(function* () {
      const stopRequested = yield* Deferred.make<void>();
      const harness = yield* makeWakeHarnessWithOptions({
        interrupt: Deferred.succeed(stopRequested, undefined),
        getContextUsage: () => Effect.succeed(CONTEXT_SUMMARY),
      });
      yield* contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000804"));
      const [reported] = breakdownUsages(harness.events);
      const { attemptId } = yield* startStreamingTurn(harness, 2);
      yield* harness.until(() => usagesOfOrdinal(harness.events, 2).length > 0);
      yield* Effect.forkScoped(
        harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: ClaudeAdapter.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          }),
        }),
      );
      yield* Deferred.await(stopRequested);
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000805", result: "Stopped." }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "interrupted");
      const usages = usagesOfOrdinal(harness.events, 2);
      assert.isAbove(usages.length, 0);
      assert.deepEqual(usages.at(-1)?.contextBreakdown, reported?.contextBreakdown);
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#328/AC-2 keeps the last breakdown while a steer result is held", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: () => Effect.succeed(CONTEXT_SUMMARY),
      });
      yield* contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000806"));
      const [reported] = breakdownUsages(harness.events);
      const { input, attemptId } = yield* startStreamingTurn(harness, 2);
      yield* harness.until(() => usagesOfOrdinal(harness.events, 2).length > 0);
      yield* harness.runtime.steerTurn({
        threadId: harness.threadId,
        runId: input.runId,
        providerThread: harness.providerThread,
        providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        }),
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-steer-breakdown"),
          text: "Steer it.",
          attachments: [],
        },
      });
      const terminalsBefore = harness.terminalEvents().length;
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000807", result: "Built." }),
          user_message_uuid: harness.promptUuid(0),
        }),
      );
      assert.equal(harness.terminalEvents().length, terminalsBefore);
      const usages = usagesOfOrdinal(harness.events, 2);
      assert.isAbove(usages.length, 0);
      assert.deepEqual(usages.at(-1)?.contextBreakdown, reported?.contextBreakdown);
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#328/AC-3 invents no breakdown for a thread that never reported one", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({});
      yield* contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000808"));
      yield* startStreamingTurn(harness, 2);
      yield* harness.until(() => usagesOfOrdinal(harness.events, 2).length > 0);
      assert.lengthOf(breakdownUsages(harness.events), 0);
      for (const usage of usagesOfOrdinal(harness.events, 2)) {
        assert.isUndefined(usage.contextBreakdown);
      }
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#291/AC-1 keeps Claude's compaction point only while Claude reports it", () =>
    Effect.gen(function* () {
      let summary: ClaudeContextUsage = CONTEXT_SUMMARY;
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: () => Effect.sync(() => summary),
      });
      yield* contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000699"));
      const startFollowUpTurn = Effect.fnUntraced(function* (ordinal: number, uuid: string) {
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-context-breakdown-${ordinal}`),
            providerTurnOrdinal: ordinal,
            text: "Again.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "stream_event",
            event: {
              type: "message_start",
              message: {
                id: `msg_native_${ordinal}`,
                usage: { input_tokens: 30, output_tokens: 1 },
              },
            },
            parent_tool_use_id: null,
            session_id: WAKE_NATIVE_SESSION,
            uuid,
          }),
        );
      });
      const usagesOf = (ordinal: number) =>
        harness.events.flatMap((event) =>
          event.type === "provider_turn.updated" &&
          event.providerTurn.ordinal === ordinal &&
          event.providerTurn.tokenUsage !== undefined
            ? [event.providerTurn.tokenUsage]
            : [],
        );
      yield* startFollowUpTurn(2, "00000000-0000-4000-8000-000000000701");
      yield* harness.until(() => usagesOf(2).length > 0);
      for (const usage of usagesOf(2)) {
        assert.equal(usage.autoCompactThreshold, 167_000);
        assert.equal(usage.contextBreakdown?.coverage, "full");
      }
      // Claude then reports auto-compact off: the turn-end usage drops the point it kept.
      summary = { ...CONTEXT_SUMMARY, isAutoCompactEnabled: false };
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000702", result: "Done." }),
      );
      yield* Queue.take(harness.terminalReceipts);
      assert.isUndefined(usagesOf(2).at(-1)?.autoCompactThreshold);
      // and the next turn streams without it.
      yield* startFollowUpTurn(3, "00000000-0000-4000-8000-000000000703");
      yield* harness.until(() => usagesOf(3).length > 0);
      for (const usage of usagesOf(3)) assert.isUndefined(usage.autoCompactThreshold);
      // Claude reports a compaction point again, then a summary with no mapped rows reports it off:
      // the point is dropped even though no breakdown is emitted for that turn.
      summary = CONTEXT_SUMMARY;
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000704", result: "Done." }),
      );
      yield* Queue.take(harness.terminalReceipts);
      yield* startFollowUpTurn(4, "00000000-0000-4000-8000-000000000705");
      yield* harness.until(() => usagesOf(4).length > 0);
      for (const usage of usagesOf(4)) assert.equal(usage.autoCompactThreshold, 167_000);
      summary = { ...CONTEXT_SUMMARY, categories: [], isAutoCompactEnabled: false };
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000706", result: "Done." }),
      );
      yield* Queue.take(harness.terminalReceipts);
      yield* startFollowUpTurn(5, "00000000-0000-4000-8000-000000000707");
      yield* harness.until(() => usagesOf(5).length > 0);
      for (const usage of usagesOf(5)) assert.isUndefined(usage.autoCompactThreshold);
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#291/AC-5 completes a turn whose summary read never answers, with its totals", () =>
    withWarnings((warnings) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          getContextUsage: () =>
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        });
        const turn = yield* Effect.forkScoped(
          contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000700")),
        );
        yield* Deferred.await(entered);
        yield* TestClock.adjust("2 seconds");
        const terminal = yield* Fiber.join(turn);
        assert.equal(terminal.status, "completed");
        assert.deepEqual(reportedContextTokens(harness.events), [11]);
        assert.lengthOf(breakdownUsages(harness.events), 0);
        assert.lengthOf(warnings, 1);
        assert.include(warnings[0], '"reason":"timeout"');
      }),
    ).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect(
    "#291/AC-5 keeps the totals and puts nothing from the provider on the wire when the read fails",
    () =>
      withWarnings((warnings) =>
        Effect.gen(function* () {
          let attempts = 0;
          const harness = yield* makeWakeHarnessWithOptions({
            getContextUsage: () =>
              Effect.suspend(() => {
                attempts += 1;
                return Effect.fail(
                  new ClaudeAdapter.ClaudeAgentSdkQueryRunnerError({
                    method: "getContextUsage",
                    cause: new Error("upstream said: token sk-provider-secret rejected"),
                  }),
                );
              }),
          });
          const terminal = yield* contextBreakdownTurn(
            harness,
            turnUsageFrames("00000000-0000-4000-8000-000000000695"),
          );
          assert.equal(terminal.status, "completed");
          assert.equal(attempts, 1);
          assert.deepEqual(reportedContextTokens(harness.events), [11]);
          assert.lengthOf(breakdownUsages(harness.events), 0);
          assert.notInclude(JSON.stringify(harness.events), "sk-provider-secret");
          assert.lengthOf(warnings, 1);
          assert.include(warnings[0], '"reason":"rejected"');
          assert.notInclude(warnings[0], "sk-provider-secret");
        }),
      ).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#291/AC-4 answers a category's items from one full read of a live session", () =>
    Effect.gen(function* () {
      const reads: Array<"summary" | "full"> = [];
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: (detail) =>
          Effect.sync(() => {
            reads.push(detail);
            return CONTEXT_SUMMARY;
          }),
      });
      yield* contextBreakdownTurn(harness, turnUsageFrames("00000000-0000-4000-8000-000000000696"));
      reads.length = 0;
      const detail = yield* harness.runtime.readContextWindowDetail!({
        providerThread: harness.providerThread,
        category: "memory_files",
      });
      assert.deepEqual(detail, {
        category: "memory_files",
        items: [{ label: "CLAUDE.md (Project)", tokens: 2_500 }],
      });
      assert.deepEqual(reads, ["full"]);
      reads.length = 0;
      const unsupported = yield* Effect.flip(
        harness.runtime.readContextWindowDetail!({
          providerThread: harness.providerThread,
          category: "context_files",
        }),
      );
      assert.equal(unsupported.reason, "unsupported");
      assert.deepEqual(reads, []);
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect(
    "#329/AC-1 keeps every item category per provider thread from one full read when the turn ends",
    () =>
      Effect.gen(function* () {
        const reads: Array<"summary" | "full"> = [];
        const kept = yield* Deferred.make<{
          readonly providerThreadId: string;
          readonly details: ReadonlyArray<ContextWindowDetailResult>;
        }>();
        const harness = yield* makeWakeHarnessWithOptions({
          getContextUsage: (detail) =>
            Effect.sync(() => {
              reads.push(detail);
              return CONTEXT_SUMMARY;
            }),
          contextWindowDetails: {
            keep: (input) => Deferred.succeed(kept, input).pipe(Effect.asVoid),
          },
        });
        yield* contextBreakdownTurn(
          harness,
          turnUsageFrames("00000000-0000-4000-8000-000000000801"),
        );
        const { providerThreadId, details } = yield* Deferred.await(kept);
        assert.equal(providerThreadId, harness.providerThread.id);
        assert.deepEqual(reads, ["summary", "full"]);
        assert.deepEqual(details.map((detail) => detail.category).toSorted(), [
          "custom_agents",
          "mcp_tools",
          "memory_files",
          "skills",
        ]);
        assert.deepEqual(details.find((detail) => detail.category === "memory_files")?.items, [
          { label: "CLAUDE.md (Project)", tokens: 2_500 },
        ]);
      }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#329/AC-4 completes a turn whose full read never answers and keeps nothing", () =>
    withWarnings((warnings) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const keeps: Array<unknown> = [];
        const harness = yield* makeWakeHarnessWithOptions({
          getContextUsage: (detail) =>
            detail === "summary"
              ? Effect.succeed(CONTEXT_SUMMARY)
              : Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
          contextWindowDetails: { keep: (input) => Effect.sync(() => void keeps.push(input)) },
        });
        const terminal = yield* contextBreakdownTurn(
          harness,
          turnUsageFrames("00000000-0000-4000-8000-000000000802"),
        );
        assert.equal(terminal.status, "completed");
        yield* Deferred.await(entered);
        yield* TestClock.adjust("10 seconds");
        yield* Effect.yieldNow;
        assert.lengthOf(keeps, 0);
        assert.lengthOf(warnings, 1);
        assert.include(warnings[0], '"reason":"timeout"');
      }),
    ).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#329/AC-4 only logs when the full read fails, with nothing from the provider", () =>
    withWarnings((warnings) =>
      Effect.gen(function* () {
        const attempted = yield* Deferred.make<void>();
        const keeps: Array<unknown> = [];
        const harness = yield* makeWakeHarnessWithOptions({
          getContextUsage: (detail) =>
            detail === "summary"
              ? Effect.succeed(CONTEXT_SUMMARY)
              : Deferred.succeed(attempted, undefined).pipe(
                  Effect.andThen(
                    Effect.fail(
                      new ClaudeAdapter.ClaudeAgentSdkQueryRunnerError({
                        method: "getContextUsage",
                        cause: new Error("upstream said: token sk-provider-secret rejected"),
                      }),
                    ),
                  ),
                ),
          contextWindowDetails: { keep: (input) => Effect.sync(() => void keeps.push(input)) },
        });
        const terminal = yield* contextBreakdownTurn(
          harness,
          turnUsageFrames("00000000-0000-4000-8000-000000000803"),
        );
        yield* Deferred.await(attempted);
        yield* Effect.yieldNow;
        assert.equal(terminal.status, "completed");
        assert.lengthOf(keeps, 0);
        assert.lengthOf(warnings, 1);
        assert.include(warnings[0], '"reason":"rejected"');
        assert.notInclude(warnings[0], "sk-provider-secret");
      }),
    ).pipe(Effect.provide(contextBreakdownLayer)),
  );

  it.effect("#291/AC-4 answers unavailable when no session is live", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: () => Effect.die("no read without a live session"),
      });
      const unavailable = yield* Effect.flip(
        harness.runtime.readContextWindowDetail!({
          providerThread: harness.providerThread,
          category: "memory_files",
        }),
      );
      assert.equal(unavailable.reason, "unavailable");
    }).pipe(Effect.provide(contextBreakdownLayer)),
  );

  // Opus starts background work and finishes; the notice then makes the process owe a wake turn.

  // An API error fails the turn, but the CLI process and its background tasks keep running.

  // A Stop closes the first process, and a turn replaces it before its stream ends.

  // From the nested subagent result in claude_nested_subagent_model's transcript.
});

it("binds an Ahrena role on resumed Claude queries without changing permissions or model", () => {
  const base = {
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    nativeThreadId: "role-resume",
    resume: true,
    cwd: "/workspace",
    permissionMode: "default" as const,
    mcpServers: { "ahrena-code": { type: "http" as const, url: "http://127.0.0.1/mcp" } },
  };
  const original = ClaudeAdapter.makeClaudeQueryOptions(base);
  const selected = ClaudeAdapter.makeClaudeQueryOptions({
    ...base,
    frameworkInstructions: "Athena coordinates; builders implement.",
  });
  assert.include(
    (selected.systemPrompt as { append: string }).append,
    "Athena coordinates; builders implement.",
  );
  assert.notInclude(
    (selected.systemPrompt as { append: string }).append,
    "Fix small review findings yourself",
  );
  assert.include(
    (original.systemPrompt as { append: string }).append,
    "Fix small review findings yourself",
  );
  assert.equal(selected.permissionMode, original.permissionMode);
  assert.equal(selected.model, original.model);
  assert.equal(selected.resume, original.resume);
  const auto = ClaudeAdapter.makeClaudeQueryOptions({
    ...base,
    frameworkInstructions: "Delegate work.",
    frameworkRole: true,
    frameworkAuto: true,
  });
  assert.include(
    (auto.systemPrompt as { append: string }).append,
    "Ahrena Auto routes each request by its own routing criteria; it does not do a specialist's work with native tools or native subagents",
  );
  assert.notInclude(
    (auto.systemPrompt as { append: string }).append,
    "Every work request requires a canonical specialist",
  );
  assert.notInclude(
    (auto.systemPrompt as { append: string }).append,
    "Ordinary coding tasks need no T3 tools",
  );
  const compatibility = ClaudeAdapter.makeClaudeQueryOptions({
    ...base,
    frameworkInstructions: "Previous Ahrena role selections no longer apply.",
    frameworkRole: false,
  });
  assert.include(
    (compatibility.systemPrompt as { append: string }).append,
    "Fix small review findings yourself",
  );
  assert.include(
    (compatibility.systemPrompt as { append: string }).append,
    "Previous Ahrena role selections no longer apply.",
  );
});
