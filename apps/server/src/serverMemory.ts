import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as KnowledgeStore from "./persistence/KnowledgeImportStore.ts";
import { approved } from "./ahrena/knowledgeImport.ts";
import {
  claudeSessionSource,
  listClaudeMemory,
  resolveClaudeMemory,
  resolveSource,
} from "./ahrena/knowledgeSources.ts";
import { claudeAccountHomes } from "./ahrena/claudeMemoryBinding.ts";
import { ServerSettingsService } from "./serverSettings.ts";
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
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    const host = yield* HostProcess.Environment;
    const home = yield* HostProcess.HomeDirectory;
    const settings = yield* Effect.serviceOption(ServerSettingsService);
    const linear = yield* Effect.serviceOption(LinearKnowledge);
    const stores = Option.isNone(sql)
      ? undefined
      : yield* Effect.all([ProjectStore.make, KnowledgeStore.make]).pipe(
          Effect.provideService(SqlClient.SqlClient, sql.value),
        );
    const context = Effect.fnUntraced(function* (
      projects: NonNullable<typeof stores>[0],
      projectId: ProjectId,
    ) {
      const project = yield* projects.get(projectId);
      if (Option.isNone(project)) return;
      const roots = (yield* projects.list({ includeDeleted: true })).map((p) => p.workspaceRoot);
      const instances = Option.isNone(settings)
        ? []
        : yield* settings.value.getSettings.pipe(
            Effect.map((value) => Object.values(value.providerInstances)),
            Effect.orElseSucceed(() => []),
          );
      return {
        projectId,
        projections,
        root: project.value.workspaceRoot,
        bindings: host.AHRENA_KNOWLEDGE_SOURCES ?? "[]",
        claude: { homes: claudeAccountHomes(home, host, instances), roots },
        ...Option.match(linear, {
          onNone: () => ({}),
          onSome: (service) => ({ linear: service }),
        }),
      };
    });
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
        // A credential proves project access; only the person's confirmed binding proves ownership.
        const absent = { kind: "absent" as const, projectId: thread.projectId };
        if (!stores) return absent;
        const ctx = yield* context(stores[0], thread.projectId).pipe(
          Effect.mapError(() => "unavailable" as const),
        );
        if (!ctx) return absent;
        const bound = yield* claudeSessionSource(ctx, {
          store: stores[1],
          environmentId: scope.environmentId,
        }).pipe(Effect.mapError(() => "unavailable" as const));
        return bound ?? absent;
      }),
    });
    const base = { ...sessions.importedMemory, prepare: sessions.prepare };
    if (!stores) return ImportedMemory.of(base);
    const [projects, store] = stores;
    const unavailable = () => "unavailable" as const;
    return ImportedMemory.of({
      ...base,
      // The gateway refuses preview, start and resume over MCP, so nothing launches here.
      knowledge: (scope) => (projectId, source, choice) => {
        const grants = { store, environmentId: scope.environmentId };
        const ctx = context(projects, projectId).pipe(Effect.mapError(unavailable));
        return {
          ...grants,
          projectId,
          launch: () => Effect.void,
          resolve: ctx.pipe(
            Effect.flatMap((found) =>
              !found
                ? Effect.undefined
                : source === "claude"
                  ? resolveClaudeMemory(found, grants, {
                      confirmedOnly: false,
                      ...(choice ? { choice } : {}),
                    }).pipe(Effect.mapError(unavailable))
                  : resolveSource(found, source),
            ),
          ),
          candidates: ctx.pipe(
            Effect.flatMap((found) =>
              found ? listClaudeMemory(found, grants) : Effect.succeed([]),
            ),
            Effect.mapError(unavailable),
          ),
        };
      },
      approved: Effect.fn("ImportedMemory.approved")(
        function* (scope, query) {
          const projectId = scope.thread.projectId;
          if (!projectId || !(yield* registry.isActive(scope))) return [];
          const ctx = yield* context(projects, projectId);
          if (!ctx) return [];
          const environmentId = scope.environmentId;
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
                source === "claude"
                  ? resolveClaudeMemory(
                      ctx,
                      { store, environmentId },
                      { confirmedOnly: true },
                    ).pipe(Effect.mapError(() => "unavailable" as const))
                  : resolveSource(ctx, source),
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
