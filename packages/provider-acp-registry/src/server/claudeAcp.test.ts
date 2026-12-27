import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { defaultAcpInitializeResult } from "@t3tools/provider-acp/testing";
import { t3AcpPromptWithInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as EffectAcpErrors from "effect-acp/errors";

import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { makeAcpRegistryAdapter } from "./adapter.ts";
import { claudeNativeSpawnRequest } from "./claudeAcp.ts";

const stubHttpLayer = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json({ version: "1.0.0", agents: [] })),
    ),
  ),
);

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const CLAUDE_SETTINGS = decodeSettings({ enabled: true, agentId: "claude-acp" });
const OTHER_SETTINGS = decodeSettings({ enabled: true, agentId: "fixture-agent" });

/** The `_meta` the registry adapter sends with each session it sets up for an agent. */
const sessionMetaFor = Effect.fn("sessionMetaFor")(function* (settings: AcpRegistrySettings) {
  const { agentId } = settings;
  let meta: unknown;
  const adapter = yield* makeAcpRegistryAdapter({
    instanceId: ProviderInstanceId.make(agentId),
    settings,
    environment: {},
    selfInvocation: yield* resolveSelfInvocation(),
    // Opening stops here: the runtime input is all this reads.
    makeRuntime: (input) =>
      Effect.suspend(() => {
        meta = input.sessionMeta?.(defaultAcpInitializeResult());
        return Effect.fail(new EffectAcpErrors.AcpSpawnError({ command: agentId, cause: "stop" }));
      }),
  });
  yield* Effect.exit(
    AdapterHarness.open(adapter, {
      modelSelection: { instanceId: ProviderInstanceId.make(agentId), model: "default" },
    }),
  );
  return meta;
});

describe("Claude ACP native spawns", () => {
  // Claude Code runs `Agent` without asking, in every permission mode, unless a rule says to ask.
  it.effect("#818/AC-8 asks Claude, and no other agent, before every native spawn", () =>
    Effect.gen(function* () {
      expect(yield* sessionMetaFor(CLAUDE_SETTINGS)).toEqual({
        claudeCode: { options: { settings: { permissions: { ask: ["Agent", "Task"] } } } },
      });
      expect(yield* sessionMetaFor(OTHER_SETTINGS)).toBeUndefined();
    }).pipe(
      Effect.scoped,
      Effect.provide(
        AcpRegistrySupport.layerFromHost.pipe(
          Layer.provide(stubHttpLayer),
          Layer.provideMerge(AdapterHarness.testLayer()),
        ),
      ),
    ),
  );

  it("#818/AC-8 reads the role and task of the spawn Claude asks to start", () => {
    const request = (toolCall: object) =>
      ({ sessionId: "session", options: [], toolCall }) as Parameters<
        typeof claudeNativeSpawnRequest
      >[0];
    const rawInput = { subagent_type: "athena", prompt: "Plan it" };
    const none = () => undefined;
    expect(
      claudeNativeSpawnRequest(request({ toolCallId: "call", name: "Agent", rawInput }), none),
    ).toEqual({ agentType: "athena", task: "Plan it" });
    // A nested spawn whose parent call is unknown still counts as a subagent's.
    expect(
      claudeNativeSpawnRequest(
        request({
          toolCallId: "call",
          name: "Task",
          rawInput,
          _meta: { claudeCode: { parentToolUseId: "gone" } },
        }),
        none,
      ),
    ).toEqual({ agentType: "athena", task: "Plan it", callerAgentType: "" });
    expect(
      claudeNativeSpawnRequest(
        request({ toolCallId: "call", name: "Bash", rawInput: { command: "ls" } }),
        none,
      ),
    ).toBeUndefined();
  });

  it("#818/AC-8 keeps a role thread's Claude ACP agent on delegate_task", () => {
    const prompt = t3AcpPromptWithInstructions({
      prompt: "Plan it",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        hasAhrenaRole: true,
      },
    });
    expect(prompt).toContain("never start a subagent with a native tool");
    expect(prompt).not.toContain("use your native tool");
  });
});
