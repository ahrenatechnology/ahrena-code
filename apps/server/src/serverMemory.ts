import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeClaudeMemorySessions } from "./ahrena/claudeMemorySessions.ts";
import { OwnedMemory } from "./ahrena/OwnedMemory.ts";
import { ImportedMemory } from "./mcp/McpGateway.ts";
import { McpSessionRegistry } from "./mcp/McpSessionRegistry.ts";
import { ProjectionStoreV2 } from "./orchestration-v2/ProjectionStore.ts";

export const layer = Layer.effect(
  ImportedMemory,
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry;
    const projections = yield* ProjectionStoreV2;
    const sessions = makeClaudeMemorySessions({
      memory: yield* OwnedMemory,
      sessions: yield* McpProviderSessions,
      registry,
      resolveSource: Effect.fnUntraced(function* (threadId, scope) {
        const caller = scope.thread;
        if (threadId !== caller.threadId || !caller.projectId) return;
        const thread = yield* projections
          .findThread(threadId)
          .pipe(Effect.mapError(() => "unavailable" as const));
        if (
          !thread ||
          thread.id !== threadId ||
          thread.deletedAt !== null ||
          thread.projectId !== caller.projectId ||
          thread.providerInstanceId !== caller.providerInstanceId
        )
          return;
        const source = yield* registry.resolveMemorySource(scope);
        if (source?.projectId !== thread.projectId) return;
        // A credential proves project access, not ownership of a legacy Claude directory.
        return { kind: "absent" as const, projectId: thread.projectId };
      }),
    });
    return ImportedMemory.of({ ...sessions.importedMemory, prepare: sessions.prepare });
  }),
);
