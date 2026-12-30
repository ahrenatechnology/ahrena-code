import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as KnowledgeStore from "./persistence/KnowledgeImportStore.ts";
import { approved } from "./ahrena/knowledgeImport.ts";
import { resolveSource } from "./ahrena/knowledgeSources.ts";
import { LinearKnowledge } from "./ahrena/linearKnowledge.ts";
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
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    const host = yield* HostProcess.Environment;
    const linear = yield* Effect.serviceOption(LinearKnowledge);
    const base = { ...sessions.importedMemory, prepare: sessions.prepare };
    if (Option.isNone(sql)) return ImportedMemory.of(base);
    const [projects, store] = yield* Effect.all([ProjectStore.make, KnowledgeStore.make]).pipe(
      Effect.provideService(SqlClient.SqlClient, sql.value),
    );
    return ImportedMemory.of({
      ...base,
      approved: Effect.fn("ImportedMemory.approved")(
        function* (scope, query) {
          const projectId = scope.thread.projectId;
          if (!projectId || !(yield* registry.isActive(scope))) return [];
          const project = yield* projects.get(projectId);
          if (Option.isNone(project)) return [];
          const ctx = {
            projectId,
            projections,
            root: project.value.workspaceRoot,
            bindings: host.AHRENA_KNOWLEDGE_SOURCES ?? "[]",
            ...Option.match(linear, {
              onNone: () => ({}),
              onSome: (service) => ({ linear: service }),
            }),
          };
          const sources = [
            "ahrena",
            "adr",
            "git",
            "github-issue",
            "github-pr",
            "github-discussion",
            "linear",
            "claude",
            "codex",
          ] as const;
          const groups = yield* Effect.forEach(
            sources,
            (source) =>
              approved(
                store,
                scope.environmentId,
                projectId,
                source,
                resolveSource(ctx, source),
                query,
              ).pipe(Effect.orElseSucceed(() => [])),
            { concurrency: 2 },
          );
          return (yield* registry.isActive(scope)) ? groups.flat().slice(0, 3) : [];
        },
        Effect.orElseSucceed(() => []),
      ),
    });
  }),
);
