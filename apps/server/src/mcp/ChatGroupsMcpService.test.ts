import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Settings from "../serverSettings.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Groups from "./ChatGroupsMcpService.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as Invocation from "./McpInvocationContext.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import { ChatGroupsToolkit } from "./toolkits/orchestrator/tools.ts";
import { chatGroupsLayer } from "./toolkits/orchestrator/handlers.ts";

const scope: Invocation.McpInvocationScope = {
  environmentId: EnvironmentId.make("workstation"),
  requestNamespace: "groups-test",
  thread: {
    threadId: ThreadId.make("caller"),
    providerSessionId: "groups-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};
const layer = (runtimeMode: "full-access" | "approval-required") => {
  const dependencies = Layer.mergeAll(
    Settings.layerTest(),
    Layer.mock(Threads.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(liveThreadShell(id, { runtimeMode })),
    }),
  );
  return McpToolAccess.HandlersLayer.layer(chatGroupsLayer).pipe(
    Layer.provideMerge(Groups.layer.pipe(Layer.provideMerge(dependencies))),
    Layer.provideMerge(Layer.succeed(Invocation.McpInvocationContext, scope)),
  );
};
it.effect(
  "organizes only the named environment's chats through MCP and preserves other settings",
  () =>
    Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const toolkit = yield* ChatGroupsToolkit;
      const invoke = (mutation: Parameters<typeof toolkit.handle<"ahrena_groups_update">>[1]) =>
        toolkit.handle("ahrena_groups_update", mutation).pipe(Stream.unwrap, Stream.runCollect);
      yield* invoke({ mutation: { action: "create", groupId: "platform", name: "Platform" } });
      yield* settings.updateChatGroups({
        action: "move",
        groupId: "platform",
        threadKeys: ["local:same"],
      });
      yield* invoke({
        mutation: { action: "move", groupId: "platform", threadIds: [ThreadId.make("same")] },
      });
      const listed = yield* toolkit
        .handle("ahrena_groups_list", {})
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(listed.at(-1)?.result).toEqual({
        groups: [{ id: "platform", name: "Platform", threadIds: ["same"] }],
      });
      yield* invoke({
        mutation: { action: "move", groupId: null, threadIds: [ThreadId.make("same")] },
      });
      const state = (yield* settings.getSettings).chatGroupSync;
      expect(state.chats["local:same"]?.groupId).toBe("platform");
      expect(state.chats["workstation:same"]?.groupId).toBeNull();
    }).pipe(Effect.provide(layer("full-access"))),
);
it.effect("rejects organization writes from an approval-required MCP caller", () =>
  Effect.gen(function* () {
    const toolkit = yield* ChatGroupsToolkit;
    yield* toolkit
      .handle("ahrena_groups_update", {
        mutation: { action: "create", groupId: "denied", name: "Denied" },
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.exit);
    const settings = yield* Settings.ServerSettingsService;
    expect((yield* settings.getSettings).chatGroupSync.groups).toEqual({});
  }).pipe(Effect.provide(layer("approval-required"))),
);
