import type { ProjectId, ThreadId } from "@t3tools/contracts";
import type { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ImportedMemory } from "../mcp/McpGateway.ts";
import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import type { McpSessionRegistry } from "../mcp/McpSessionRegistry.ts";
import type { Instance, OwnedMemory } from "./OwnedMemory.ts";
import { ownedMemoryScope } from "./ownedMemoryScope.ts";
import { syncClaudeMemory } from "./claudeMemorySync.ts";

export type ClaudeMemorySource =
  | { readonly kind: "absent"; readonly projectId: ProjectId; readonly directory?: never }
  | {
      readonly kind: "claude";
      readonly projectId: ProjectId;
      readonly directory: string;
      readonly importsStopped?: true;
    };
interface Dependencies {
  readonly memory: Pick<OwnedMemory["Service"], "getInstance">;
  readonly registry: Pick<McpSessionRegistry["Service"], "isActive">;
  readonly sessions: Pick<McpProviderSessions["Service"], "read">;
  // Server-owned projection and Claude account lookup. Never resolve a tool argument.
  readonly resolveSource: (
    threadId: ThreadId,
    scope: McpThreadInvocationScope,
  ) => Effect.Effect<ClaudeMemorySource | undefined, "unavailable">;
}
type Binding = ClaudeMemorySource & {
  readonly providerInstanceId: McpThreadInvocationScope["thread"]["providerInstanceId"];
  readonly instance: Instance;
  paths: ReadonlySet<string> | undefined;
};
interface ClaudeMemorySessions {
  readonly prepare: (
    scope: McpThreadInvocationScope,
    mode?: Parameters<typeof syncClaudeMemory>[3],
  ) => Effect.Effect<void>;
  readonly importedMemory: ImportedMemory["Service"] &
    Required<Pick<ImportedMemory["Service"], "importedPaths">>;
}

const authorized = Effect.fnUntraced(function* (
  deps: Dependencies,
  scope: McpThreadInvocationScope,
) {
  const caller = scope.thread;
  if (
    scope.client ||
    !caller.projectId ||
    caller.projectId.trim() !== caller.projectId ||
    !(yield* deps.registry.isActive(scope))
  )
    return;
  const session = yield* deps.sessions.read(caller.threadId);
  if (
    !session ||
    session.threadId !== caller.threadId ||
    session.environmentId !== scope.environmentId ||
    session.providerSessionId !== caller.providerSessionId ||
    session.providerInstanceId !== caller.providerInstanceId ||
    session.mcpProject?.id !== caller.projectId
  )
    return;
  const projectId = caller.projectId;
  const source = yield* deps.resolveSource(caller.threadId, scope).pipe(
    Effect.tapError(() =>
      Effect.flatMap(randomUuidV4, (correlationId) =>
        Effect.logWarning("Claude memory import failed", {
          operation: "resolveSource",
          owner: ownedMemoryScope(projectId).project,
          correlationId,
        }),
      ),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  if (!source || source.projectId !== caller.projectId) return;
  if (
    source.kind === "absent"
      ? source.directory !== undefined
      : source.kind !== "claude" || !source.directory
  )
    return;
  const current = yield* deps.memory.getInstance;
  if (
    Option.isNone(current) ||
    !current.value.instanceId ||
    current.value.instanceId.trim() !== current.value.instanceId
  )
    return;
  if (!(yield* deps.registry.isActive(scope))) return;
  return { ...source, providerInstanceId: session.providerInstanceId, instance: current.value };
});

export function makeClaudeMemorySessions(deps: Dependencies): ClaudeMemorySessions {
  const bindings = new WeakMap<
    McpThreadInvocationScope["thread"],
    { binding: Binding | undefined }
  >();
  const current = Effect.fnUntraced(function* (scope: McpThreadInvocationScope, binding: Binding) {
    const source = yield* authorized(deps, scope);
    if (
      bindings.get(scope.thread)?.binding !== binding ||
      source?.instance !== binding.instance ||
      source.projectId !== binding.projectId ||
      source.providerInstanceId !== binding.providerInstanceId ||
      source.kind !== binding.kind ||
      source.directory !== binding.directory
    )
      return Option.none<Instance>();
    return Option.some(binding.instance);
  });
  const prepare = Effect.fn("ClaudeMemory.prepare")(function* (
    scope: McpThreadInvocationScope,
    mode: Parameters<typeof syncClaudeMemory>[3] = "refresh",
  ) {
    const previous = bindings.get(scope.thread)?.binding;
    // Invalidate any in-flight lookup before the first wait, even if preparation fails.
    const attempt: { binding: Binding | undefined } = {
      binding: previous && { ...previous, paths: undefined },
    };
    bindings.set(scope.thread, attempt);
    const initial = yield* deps.memory.getInstance;
    if (Option.isNone(initial)) return;
    const source = yield* authorized(deps, scope);
    if (
      !source ||
      source.instance !== initial.value ||
      bindings.get(scope.thread) !== attempt ||
      (previous &&
        (previous.projectId !== source.projectId ||
          previous.providerInstanceId !== source.providerInstanceId))
    )
      return;
    const binding: Binding = { ...source, paths: undefined };
    attempt.binding = binding;
    if (source.kind === "absent") {
      binding.paths = new Set();
      return;
    }
    const result = yield* syncClaudeMemory(
      { getInstance: current(scope, binding) },
      {
        instanceId: source.instance.instanceId,
        projectId: source.projectId,
        providerInstanceId: source.providerInstanceId,
      },
      source.directory,
      source.importsStopped ? "keep" : mode,
    );
    if (Option.isSome(result) && result.value.ready) binding.paths = result.value.paths;
  });
  const validated = Effect.fnUntraced(function* (scope: McpThreadInvocationScope) {
    const binding = bindings.get(scope.thread)?.binding;
    if (!binding?.paths) return;
    const active = yield* current(scope, binding);
    if (Option.isNone(active)) {
      binding.paths = undefined;
      return;
    }
    if (bindings.get(scope.thread)?.binding === binding && binding.paths) return binding;
  });
  const importedMemory: ClaudeMemorySessions["importedMemory"] = {
    importedPaths: Effect.fn("ClaudeMemory.importedPaths")(function* (
      scope: McpThreadInvocationScope,
    ) {
      const binding = yield* validated(scope);
      return new Set(binding?.paths);
    }),
    forSession: Effect.fn("ClaudeMemory.forSession")(function* (scope: McpThreadInvocationScope) {
      return (yield* validated(scope))?.instance;
    }),
  };
  return { prepare, importedMemory };
}
