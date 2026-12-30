// Labs: agents reach the HTTP MCP servers Ahrena signed in to through Ahrena's own endpoint,
// /mcp/up/<name>. Provider config holds only that URL and the session's Ahrena bearer; Ahrena adds
// the upstream's token on the last hop (McpGatewayHttp).
import {
  type MessageId,
  type OrchestrationV2ConversationMessage,
  type OwnedMemoryLayer,
  type OwnedMemoryRequest,
  type RunId,
  type McpHttpTransport,
  type ProviderInstanceId,
  type ResolvedMcpServer,
  type ThreadId,
} from "@t3tools/contracts";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import * as Config from "effect/Config";
import {
  manageMemory,
  memoryUnavailable,
  type KnowledgeFactory,
} from "../ahrena/ownedMemoryManagement.ts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { OwnedMemory, type Instance } from "../ahrena/OwnedMemory.ts";
import {
  interleave,
  learningPath,
  memoryLayerScope,
  type ownedMemoryScope,
} from "../ahrena/ownedMemoryScope.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import {
  allowsAutoMemory,
  autoMemoryAccess,
  learningKind,
  learningAction,
  learningLayer,
  recordRetrieval,
} from "../ahrena/autoMemory.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import { McpSessionRegistry } from "./McpSessionRegistry.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";
import { agentTools } from "./resolveAgentTools.ts";

export const MCP_GATEWAY_PATH_PREFIX = "/mcp/up/";

// Check the current session as well as the original grant. A replaced credential
// can still be held by an in-flight invocation.
export const gatewayMemoryAccess = Effect.fn("McpGateway.memoryAccess")(function* (
  scope: McpThreadInvocationScope,
  instance: Instance,
  request: Parameters<typeof autoMemoryAccess>[2],
  evidence?: Parameters<typeof autoMemoryAccess>[4],
  guarded = false,
) {
  const sessions = yield* McpProviderSessions;
  const caller = scope.thread;
  const session = yield* sessions.read(caller.threadId);
  if (
    !session ||
    session.environmentId !== scope.environmentId ||
    session.threadId !== caller.threadId ||
    session.providerSessionId !== caller.providerSessionId ||
    session.providerInstanceId !== caller.providerInstanceId ||
    session.mcpProject?.id !== caller.projectId
  )
    return "deny" as const;
  const memory = yield* Effect.serviceOption(OwnedMemory);
  const registry = yield* McpSessionRegistry;
  if (!(yield* registry.isActive(scope))) return "deny" as const;
  if (Option.isNone(memory)) return "skip" as const;
  const status = yield* memory.value.getStatus;
  const current = yield* memory.value.getInstance;
  if (Option.isSome(current) && current.value !== instance) return "deny" as const;
  return autoMemoryAccess(
    session,
    instance,
    request,
    Option.isSome(current) && allowsAutoMemory(status, request.operation, guarded),
    evidence,
  );
});

export interface McpGatewayUpstream {
  readonly name: ResolvedMcpServer["name"];
  readonly transport: McpHttpTransport;
}

interface ThreadBinding {
  /** The provider session credential the routed URLs were issued with. */
  readonly credentialId: string;
  readonly providerInstanceId: ProviderInstanceId;
  /** HTTP servers the gateway may sign in to, as configured, secrets materialized. */
  readonly candidates: ReadonlyMap<string, McpGatewayUpstream>;
  /** The subset the session was pointed at the gateway for. */
  readonly routed: ReadonlySet<string>;
  /** Upstream MCP session ids each routed server issued to this credential. */
  readonly sessions: Map<string, Set<string>>;
  /** Routed servers Ahrena holds no usable grant for, as the relay last found. */
  readonly signInRequired: Set<string>;
  /** Done once the binding is replaced or revoked; open relays end with it. */
  readonly revoked: Deferred.Deferred<void>;
}

export interface McpGatewayRouteInput {
  readonly enabled: boolean;
  readonly providerInstanceId: ProviderInstanceId;
  readonly threadId: ThreadId;
  readonly credentialId: string;
  /** Ahrena's own MCP endpoint, `…/mcp`, as the session reaches it. */
  readonly endpoint: string;
  readonly authorizationHeader: string;
  readonly tools: McpProviderSessionTools;
}

export interface McpGatewayRoute {
  readonly upstream: McpGatewayUpstream;
  /** Completes when the route stops being authorized: revoked, replaced, or settings changed. */
  readonly ended: Effect.Effect<void>;
  /** False once `ended` has completed. */
  readonly active: Effect.Effect<boolean>;
  readonly ownsSession: (sessionId: string) => boolean;
  readonly claimSession: (sessionId: string) => void;
  /** Records whether the upstream needs T3 to sign it in again. */
  readonly setSignInRequired: (required: boolean) => void;
  readonly dropSession: (sessionId: string) => void;
}

export class McpGateway extends Context.Service<
  McpGateway,
  {
    /**
     * Records the thread's upstreams and returns its tools with every server T3 holds a sign-in
     * for pointed at the gateway. Off, or for another provider, the tools come back unchanged.
     */
    readonly route: (input: McpGatewayRouteInput) => Effect.Effect<McpProviderSessionTools>;
    /** A server Ahrena itself signs in to for this thread's gateway sessions on this provider. */
    readonly signInTarget: (
      threadId: ThreadId,
      providerInstanceId: ProviderInstanceId,
      name: string,
    ) => Effect.Effect<McpGatewayUpstream | undefined>;
    /** The route a session credential holds to a server; undefined refuses the request. */
    readonly upstream: (
      scope: McpThreadInvocationScope,
      name: string,
    ) => Effect.Effect<McpGatewayRoute | undefined>;
    /** Whether the thread's routed server waits on a Ahrena sign-in. */
    readonly signInRequired: (threadId: ThreadId, name: string) => Effect.Effect<boolean>;
    /** Whether the thread's current route sends this server through the gateway. */
    readonly routes: (threadId: ThreadId, name: string) => Effect.Effect<boolean>;
    readonly forgetThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly revokeCredential: (credentialId: string) => Effect.Effect<void>;
    /** Ends every open relay so the next request is checked against current settings. */
    readonly policyChanged: Effect.Effect<void>;
    /** Ends open relays to one server, such as after Ahrena signs out of it; others keep running. */
    readonly serverChanged: (name: string) => Effect.Effect<void>;
    /** Threads whose current route offers this server, routed through Ahrena or not yet. */
    readonly threadsOffering: (name: string) => Effect.Effect<ReadonlyArray<ThreadId>>;
  }
>()("ahrena-code/mcp/McpGateway") {}

const asUpstream = (server: ResolvedMcpServer): McpGatewayUpstream | undefined =>
  server.transport.type === "http" && parseCredentialDestination(server.transport.url) !== undefined
    ? { name: server.name, transport: server.transport }
    : undefined;

/**
 * With the gateway on, every server the provider keeps for itself still loses a client secret
 * from settings: Ahrena alone decides where that may be sent, whatever the address or sign-in state.
 */
const withoutConfiguredSecret = (server: ResolvedMcpServer): ResolvedMcpServer => {
  if (server.transport.type !== "http" || server.transport.oauth?.clientSecret === undefined) {
    return server;
  }
  const { clientSecret: _secret, ...publicClient } = server.transport.oauth;
  return { name: server.name, transport: { ...server.transport, oauth: publicClient } };
};

const make = Effect.gen(function* () {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const bindings = yield* Ref.make(new Map<ThreadId, ThreadBinding>());
  const policyEpoch = yield* Ref.make(yield* Deferred.make<void>());
  const serverEpochs = yield* Ref.make(new Map<string, Deferred.Deferred<void>>());
  const serverEpoch = Effect.fnUntraced(function* (name: string) {
    const known = (yield* Ref.get(serverEpochs)).get(name);
    if (known !== undefined) return known;
    const fresh = yield* Deferred.make<void>();
    return yield* Ref.modify(serverEpochs, (current) => {
      const raced = current.get(name);
      return raced !== undefined ? [raced, current] : [fresh, new Map(current).set(name, fresh)];
    });
  });

  /** Removes bindings matching `drop` and ends their relays. */
  const removeWhere = (drop: (threadId: ThreadId, binding: ThreadBinding) => boolean) =>
    Ref.modify(bindings, (map) => {
      const removed: Array<ThreadBinding> = [];
      const next = new Map(map);
      for (const [threadId, binding] of map) {
        if (!drop(threadId, binding)) continue;
        next.delete(threadId);
        removed.push(binding);
      }
      return [removed, removed.length === 0 ? map : next] as const;
    }).pipe(
      Effect.flatMap((removed) =>
        Effect.forEach(removed, (binding) => Deferred.succeed(binding.revoked, undefined), {
          discard: true,
        }),
      ),
    );

  const route = Effect.fn("McpGateway.route")(function* (input: McpGatewayRouteInput) {
    if (!input.enabled) {
      yield* removeWhere((threadId) => threadId === input.threadId);
      return input.tools;
    }
    const candidates = new Map<string, McpGatewayUpstream>();
    const routed = new Set<string>();
    const servers: Array<ResolvedMcpServer> = [];
    for (const server of input.tools.servers) {
      const upstream = asUpstream(server);
      if (upstream === undefined) {
        servers.push(withoutConfiguredSecret(server));
        continue;
      }
      candidates.set(server.name, upstream);
      if (!(yield* oauth.holdsToken(server))) {
        servers.push(withoutConfiguredSecret(server));
        continue;
      }
      routed.add(server.name);
      servers.push({
        name: server.name,
        transport: {
          type: "http",
          url: `${input.endpoint}/up/${server.name}`,
          headers: [{ name: "Authorization", value: input.authorizationHeader, sensitive: true }],
        },
      });
    }
    const freshRevoked = yield* Deferred.make<void>();
    const displaced = yield* Ref.modify(bindings, (map) => {
      const previous = map.get(input.threadId);
      const same =
        previous !== undefined &&
        previous.credentialId === input.credentialId &&
        previous.providerInstanceId === input.providerInstanceId &&
        sameUpstreams(previous, candidates, routed);
      if (same) return [undefined, map] as const;
      const binding: ThreadBinding = {
        credentialId: input.credentialId,
        providerInstanceId: input.providerInstanceId,
        candidates,
        routed,
        sessions: new Map(),
        signInRequired: new Set(),
        revoked: freshRevoked,
      };
      return [previous, new Map(map).set(input.threadId, binding)] as const;
    });
    if (displaced !== undefined) {
      // A changed or raced route ends the displaced binding's relays immediately.
      yield* Deferred.succeed(displaced.revoked, undefined);
    }
    return agentTools(servers, input.tools.disabledSkills, input.tools.disabledAgentMcpServers);
  });

  const signInTarget = Effect.fn("McpGateway.signInTarget")(function* (
    threadId: ThreadId,
    providerInstanceId: ProviderInstanceId,
    name: string,
  ) {
    const binding = (yield* Ref.get(bindings)).get(threadId);
    if (binding === undefined || binding.providerInstanceId !== providerInstanceId)
      return undefined;
    return binding.candidates.get(name);
  });

  const upstream = Effect.fn("McpGateway.upstream")(function* (
    scope: McpThreadInvocationScope,
    name: string,
  ) {
    const binding = (yield* Ref.get(bindings)).get(scope.thread.threadId);
    if (binding === undefined) return undefined;
    // A credential the thread has since replaced reaches nothing, even while it still resolves.
    if (
      binding.credentialId !== scope.thread.providerSessionId ||
      binding.providerInstanceId !== scope.thread.providerInstanceId
    )
      return undefined;
    if (!binding.routed.has(name)) return undefined;
    const target = binding.candidates.get(name);
    if (target === undefined) return undefined;
    const epoch = yield* Ref.get(policyEpoch);
    const serverEnded = yield* serverEpoch(name);
    const sessions = binding.sessions.get(name) ?? new Set<string>();
    binding.sessions.set(name, sessions);
    return {
      upstream: target,
      ended: Effect.raceAll([
        Deferred.await(binding.revoked),
        Deferred.await(epoch),
        Deferred.await(serverEnded),
      ]),
      active: Effect.all([
        Deferred.isDone(binding.revoked),
        Deferred.isDone(epoch),
        Deferred.isDone(serverEnded),
      ]).pipe(Effect.map((done) => !done.some(Boolean))),
      ownsSession: (sessionId: string) => sessions.has(sessionId),
      claimSession: (sessionId: string) => void sessions.add(sessionId),
      setSignInRequired: (required: boolean) =>
        void (required ? binding.signInRequired.add(name) : binding.signInRequired.delete(name)),
      dropSession: (sessionId: string) => void sessions.delete(sessionId),
    } satisfies McpGatewayRoute;
  });

  const policyChanged = Effect.gen(function* () {
    const fresh = yield* Deferred.make<void>();
    const ended = yield* Ref.getAndSet(policyEpoch, fresh);
    yield* Deferred.succeed(ended, undefined);
  });

  return McpGateway.of({
    route,
    signInTarget,
    upstream,
    signInRequired: Effect.fn("McpGateway.signInRequired")(function* (
      threadId: ThreadId,
      name: string,
    ) {
      const binding = (yield* Ref.get(bindings)).get(threadId);
      return binding?.routed.has(name) === true && binding.signInRequired.has(name);
    }),
    routes: Effect.fn("McpGateway.routes")(function* (threadId: ThreadId, name: string) {
      return (yield* Ref.get(bindings)).get(threadId)?.routed.has(name) === true;
    }),
    forgetThread: Effect.fn("McpGateway.forgetThread")(function* (threadId: ThreadId) {
      yield* removeWhere((candidate) => candidate === threadId);
    }),
    revokeCredential: Effect.fn("McpGateway.revokeCredential")(function* (credentialId: string) {
      yield* removeWhere((_, binding) => binding.credentialId === credentialId);
    }),
    policyChanged,
    serverChanged: Effect.fn("McpGateway.serverChanged")(function* (name: string) {
      const ended = yield* Ref.modify(serverEpochs, (current) => {
        const next = new Map(current);
        next.delete(name);
        return [current.get(name), next] as const;
      });
      if (ended !== undefined) yield* Deferred.succeed(ended, undefined);
    }),
    threadsOffering: Effect.fn("McpGateway.threadsOffering")(function* (name: string) {
      return [...(yield* Ref.get(bindings))]
        .filter(([, binding]) => binding.candidates.has(name))
        .map(([threadId]) => threadId);
    }),
  });
});

function sameUpstreams(
  binding: ThreadBinding,
  candidates: ReadonlyMap<string, McpGatewayUpstream>,
  routed: ReadonlySet<string>,
) {
  if (binding.routed.size !== routed.size || binding.candidates.size !== candidates.size) {
    return false;
  }
  for (const name of routed) if (!binding.routed.has(name)) return false;
  for (const [name, upstream] of candidates) {
    const known = binding.candidates.get(name);
    if (known === undefined || JSON.stringify(known) !== JSON.stringify(upstream)) return false;
  }
  return true;
}

export const layer = Layer.effect(McpGateway, make);

// Only the importer can bind a verified instance to a credential after import.
// Absent in production until both the runtime and the import are ready.
export class ImportedMemory extends Context.Service<
  ImportedMemory,
  {
    readonly approved?: (
      scope: McpThreadInvocationScope,
      query: string,
    ) => Effect.Effect<ReadonlyArray<{ path: string; text: string }>>;
    readonly importedPaths?: (
      scope: McpThreadInvocationScope,
    ) => Effect.Effect<ReadonlySet<string>>;
    readonly prepare?: (scope: McpThreadInvocationScope) => Effect.Effect<void>;
    readonly forSession: (scope: McpThreadInvocationScope) => Effect.Effect<Instance | undefined>;
    // The gateway uses it only to list Claude Code memory and revoke its binding.
    readonly knowledge?: (scope: McpThreadInvocationScope) => KnowledgeFactory;
  }
>()("ahrena-code/mcp/McpGateway/ImportedMemory") {}

type MemoryCommand =
  | { readonly operation: "query"; readonly query: string }
  | {
      readonly operation: "read";
      readonly path: string;
      readonly layer?: OwnedMemoryLayer | undefined;
    }
  | { readonly operation: "write"; readonly messageId: MessageId; readonly text: string };

const skip = { status: "skip" } as const;
const deny = { status: "deny" } as const;
const memoryPath = (path: unknown): path is string =>
  typeof path === "string" &&
  path.length <= 240 &&
  /^(?:imports\/claude|learnings|notes(?:\/[a-zA-Z0-9_-]+)*)\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.md$/.test(
    path,
  );

interface MemoryPage {
  readonly path: string;
  readonly text: string;
  readonly layer?: OwnedMemoryLayer;
}

const contextOnly = (pages: ReadonlyArray<MemoryPage>) =>
  ({ status: "context-only", pages }) as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function memoryResult(
  value: unknown,
  command: MemoryCommand,
  layer: OwnedMemoryLayer,
  coordinates: ReturnType<typeof ownedMemoryScope>,
  allowed: (path: string) => boolean,
) {
  if (
    !record(value) ||
    (value.isError !== undefined && value.isError !== false) ||
    !Array.isArray(value.content) ||
    value.content.length !== 1
  )
    return skip;
  const block: unknown = value.content[0];
  if (!record(block) || block.type !== "text" || typeof block.text !== "string") return skip;
  let data: unknown;
  try {
    data = JSON.parse(block.text);
  } catch {
    return skip;
  }
  if (!record(data)) return skip;
  if (command.operation === "write")
    return data.path === learningPath(command.text) &&
      typeof data.page_id === "string" &&
      data.page_id.length > 0
      ? ({ status: "written" } as const)
      : skip;
  if (command.operation === "read")
    return data.path === command.path && allowed(command.path) && typeof data.body === "string"
      ? contextOnly([{ path: command.path, text: data.body }])
      : skip;
  // ai-memory v3.7.3 omits coordinates on ordinary hits from the explicit scopes list.
  if (!Array.isArray(data.hits)) return skip;
  const pages: MemoryPage[] = [];
  for (const hit of data.hits) {
    if (
      record(hit) &&
      hit.scope === undefined &&
      ((hit.workspace === undefined && hit.project === undefined) ||
        (hit.workspace === coordinates.workspace && hit.project === coordinates.project)) &&
      memoryPath(hit.path) &&
      allowed(hit.path) &&
      typeof hit.snippet === "string"
    )
      // An untagged page is a project page, as before global memory existed.
      pages.push({ path: hit.path, text: hit.snippet, ...(layer === "global" ? { layer } : {}) });
  }
  return contextOnly(pages);
}

// The registry preserves the caller object for one credential. A restart must
// not silently move an already-authorized caller to a replacement instance.
const memoryBindings = new WeakMap<McpThreadInvocationScope["thread"], WeakRef<Instance>>();

const preparations = new WeakMap<
  McpThreadInvocationScope["thread"],
  {
    readonly instance: Instance;
    readonly prepare: NonNullable<ImportedMemory["Service"]["prepare"]>;
    readonly run: Effect.Effect<boolean>;
  }
>();

const prepareMemory = Effect.fnUntraced(function* (
  scope: McpThreadInvocationScope,
  instance: Instance,
  prepare: NonNullable<ImportedMemory["Service"]["prepare"]>,
) {
  const run: Effect.Effect<boolean> = yield* Effect.cached(
    Effect.suspend(() => prepare(scope)).pipe(
      Effect.as(true),
      Effect.catchDefect(() =>
        Effect.logWarning("memory.dispatch-failed", {
          operation: "prepare",
          category: "import",
        }).pipe(Effect.as(false)),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (preparations.get(scope.thread)?.run === run) preparations.delete(scope.thread);
        }),
      ),
    ),
  );
  const existing = preparations.get(scope.thread);
  if (existing?.instance === instance && existing.prepare === prepare) return yield* existing.run;
  preparations.set(scope.thread, { instance, prepare, run });
  return yield* run;
});

interface MemoryCapture {
  readonly instance: Instance;
  readonly instanceId: string;
  readonly guarded: boolean;
}

const learningMode = Config.String("AHRENA_MEMORY_LEARNING").pipe(
  Config.withDefault("assisted"),
  Effect.orElseSucceed(() => "manual"),
);

const dispatchMemoryAt = Effect.fn("McpGateway.dispatchMemory")(
  function* (scope: McpThreadInvocationScope, command: MemoryCommand, expected: MemoryCapture) {
    const source = yield* Effect.serviceOption(ImportedMemory);
    if (Option.isNone(source)) return skip;
    const { threadId, projectId } = scope.thread;
    if (!projectId) return deny;
    const memory = yield* Effect.serviceOption(OwnedMemory);
    if (Option.isNone(memory)) return skip;
    const current = yield* memory.value.getInstance;
    if (Option.isNone(current)) return skip;
    const instance = current.value;
    if (expected.instance !== instance || expected.instanceId !== instance.instanceId) return deny;
    const binding = memoryBindings.get(scope.thread);
    const replacing = binding && binding.deref() !== instance;
    if (replacing && !source.value.prepare) return deny;
    const store = yield* ProjectionStoreV2;
    const identity = { projectId, instanceId: instance.instanceId };
    // A query reads both layers; a read or a write names the one it goes to.
    const targets: ReadonlyArray<OwnedMemoryLayer> =
      command.operation === "query"
        ? ["project", "global"]
        : [
            command.operation === "write"
              ? learningLayer(command.text)
              : (command.layer ?? "project"),
          ];
    const request =
      command.operation === "write"
        ? { ...identity, operation: "write" as const, text: command.text }
        : { ...identity, operation: "read" as const };
    const authorize = Effect.gen(function* () {
      const thread = yield* store.findThread(threadId);
      if (
        !thread ||
        thread.id !== threadId ||
        thread.deletedAt !== null ||
        thread.projectId !== projectId
      )
        return "deny" as const;
      let evidence: Parameters<typeof autoMemoryAccess>[4];
      if (command.operation === "write") {
        const message = (yield* store.getMessagesById(threadId, [command.messageId])).get(
          command.messageId,
        );
        if (!directUser(message, threadId)) return "deny" as const;
        const kind = learningKind(message.text);
        if (!kind) return "deny" as const;
        evidence = { ...identity, threadId, source: "user", kind, text: message.text };
      }
      return yield* gatewayMemoryAccess(scope, instance, request, evidence, expected.guarded);
    });
    let name: string;
    let args: Record<string, unknown>;
    switch (command.operation) {
      case "write": {
        if (
          typeof command.text !== "string" ||
          learningAction(command.text, yield* learningMode) !== "create"
        )
          return deny;
        name = "memory_write_page";
        args = {
          path: learningPath(command.text),
          body: command.text,
          create_only: true,
        };
        break;
      }
      case "read":
        if (!memoryPath(command.path)) return deny;
        name = "memory_read_page";
        args = { path: command.path, include_related: false };
        break;
      case "query":
        if (typeof command.query !== "string" || !command.query.trim()) return deny;
        name = "memory_query";
        args = { query: command.query, global: false };
        break;
      default:
        return deny;
    }
    const access = yield* authorize;
    if (access === "skip") return skip;
    if (access === "deny") return deny;
    let imported = replacing ? undefined : yield* source.value.forSession(scope);
    if (!imported && source.value.prepare) {
      const before = yield* authorize;
      if (before === "skip") return skip;
      if (before !== access) return deny;
      if (Option.getOrUndefined(yield* memory.value.getInstance) !== instance) return deny;
      if (!(yield* prepareMemory(scope, instance, source.value.prepare))) return skip;
      const after = yield* authorize;
      if (after === "skip") return skip;
      if (after !== access) return deny;
      imported = yield* source.value.forSession(scope);
    }
    if (!imported) return skip;
    if (imported !== instance) return deny;
    const paths = command.operation === "write" ? undefined : source.value.importedPaths;
    const beforePaths = new Set(paths ? yield* paths(scope) : []);
    // Imported pages exist only in the project layer.
    const allowed = (
      path: string,
      layer: OwnedMemoryLayer,
      current: ReadonlySet<string> = beforePaths,
    ) =>
      path.startsWith("learnings/") ||
      path.startsWith("notes/") ||
      (layer === "project" && beforePaths.has(path) && current.has(path));
    if (command.operation === "read" && !allowed(command.path, command.layer ?? "project"))
      return deny;

    const confirmed = yield* authorize;
    if (confirmed === "skip") return skip;
    if (confirmed !== access) return deny;
    const existing = memoryBindings.get(scope.thread);
    if (existing?.deref() !== instance) {
      if (existing !== binding) return deny;
      memoryBindings.set(scope.thread, new WeakRef(instance));
    }
    const responses = yield* Effect.forEach(targets, (layer) => {
      const coordinates = memoryLayerScope(layer, projectId);
      const scoped =
        command.operation === "query"
          ? { ...args, scopes: [coordinates] }
          : { ...coordinates, ...args };
      return Effect.map(Effect.result(instance.callTool(name, scoped)), (response) => ({
        layer,
        coordinates,
        response,
      }));
    });
    for (const { response } of responses)
      if (
        response._tag === "Failure" &&
        (command.operation !== "query" || response.failure !== "query_scope_not_found")
      )
        return yield* Effect.fail(response.failure);
    const reviewed =
      command.operation === "query" && source.value.approved
        ? yield* source.value.approved(scope, command.query)
        : [];
    const afterPaths = paths ? yield* paths(scope) : beforePaths;
    if (command.operation !== "write" && (yield* source.value.forSession(scope)) !== instance)
      return skip;
    if ((yield* authorize) !== access || memoryBindings.get(scope.thread)?.deref() !== instance)
      return skip;
    const results = [];
    for (const { layer, coordinates, response } of responses) {
      if (response._tag === "Failure") continue;
      const result = memoryResult(response.success, command, layer, coordinates, (path) =>
        allowed(path, layer, afterPaths),
      );
      if (result.status !== "context-only") return result;
      results.push(result.pages);
    }
    if (!results.length) return contextOnly(reviewed);
    const pages = interleave(results);
    return contextOnly(reviewed.length ? [...pages, ...reviewed].slice(0, 3) : pages);
  },
  (effect, _scope, command, _expected: MemoryCapture) =>
    Effect.catch(effect, (error) => {
      const { operation } = command;
      if (operation !== "query" && operation !== "read" && operation !== "write")
        return Effect.succeed(skip);
      return Effect.logWarning("memory.dispatch-failed", {
        operation,
        category:
          error === "page_not_found" ||
          error === "precondition_failed" ||
          error === "query_scope_not_found"
            ? error
            : error === "unavailable"
              ? "transport"
              : "projection",
      }).pipe(Effect.as(skip));
    }),
);

const captureMemory = Effect.gen(function* () {
  const memory = yield* Effect.serviceOption(OwnedMemory);
  if (Option.isNone(memory)) return;
  const current = yield* memory.value.getInstance;
  if (Option.isSome(current))
    return { instance: current.value, instanceId: current.value.instanceId };
});

export const dispatchMemory = Effect.fnUntraced(function* (
  scope: McpThreadInvocationScope,
  command: MemoryCommand,
) {
  const captured = yield* captureMemory;
  if (!captured) return skip;
  return yield* dispatchMemoryAt(scope, command, { ...captured, guarded: false });
});

const autoMemoryScope = Effect.fnUntraced(function* (
  threadId: ThreadId,
  credentialId: string,
  guarded = false,
) {
  const captured = yield* captureMemory;
  if (!captured) return skip;
  const sessions = yield* McpProviderSessions;
  const session = yield* sessions.read(threadId);
  if (!session || session.providerSessionId !== credentialId) return deny;
  const registry = yield* McpSessionRegistry;
  const scope = yield* registry.resolve(session.authorizationHeader.replace(/^Bearer\s+/, ""));
  if (
    !scope ||
    scope.thread.threadId !== threadId ||
    scope.thread.providerSessionId !== credentialId
  )
    return deny;
  return {
    ...captured,
    scope,
    dispatch: (command: MemoryCommand) =>
      dispatchMemoryAt(scope, command, { ...captured, guarded }),
  };
});

export const lookupAutoMemory = Effect.fn("McpGateway.lookupAutoMemory")(function* (
  threadId: ThreadId,
  credentialId: string,
  query: string,
  guarded = false,
) {
  const session = yield* autoMemoryScope(threadId, credentialId, guarded);
  if ("status" in session) return;
  const hits = yield* session.dispatch({ operation: "query", query: query.slice(0, 512) });
  if (hits.status !== "context-only") return;
  const pages: Array<{ path: string; text: string }> = [];
  // A path in both layers names the project's page, as memory management resolves it.
  const found = new Map<string, (typeof hits.pages)[number]>();
  for (const hit of hits.pages) {
    const known = found.get(hit.path);
    if (!known || (known.layer === "global" && hit.layer !== "global")) found.set(hit.path, hit);
  }
  for (const hit of [...found.values()].slice(0, 3)) {
    const { path } = hit;
    if (path.startsWith("imports/knowledge/")) {
      pages.push({ path, text: hit.text });
      continue;
    }
    const result = yield* session.dispatch({ operation: "read", path, layer: hit.layer });
    if (result.status !== "context-only") return;
    for (const page of result.pages)
      pages.push({ path: page.path, text: page.text.slice(0, 1600) });
  }
  const projectId = session.scope.thread.projectId;
  if (!projectId) return;
  yield* recordRetrieval(session.instance, projectId, pages);
  const context = yield* Effect.context<McpProviderSessions | McpSessionRegistry>();
  return Effect.gen(function* () {
    const source = yield* Effect.serviceOption(ImportedMemory);
    if (
      Option.isNone(source) ||
      (yield* source.value.forSession(session.scope)) !== session.instance
    )
      return;
    const access = yield* gatewayMemoryAccess(
      session.scope,
      session.instance,
      { operation: "read", projectId, instanceId: session.instanceId },
      undefined,
      guarded,
    );
    if (access !== "context-only") return;
    if (!pages.some((page) => page.path.startsWith("imports/knowledge/"))) return pages;
    const current = yield* (
      source.value.approved?.(session.scope, query.slice(0, 512)) ?? Effect.succeed([])
    );
    return pages.filter(
      (page) =>
        !page.path.startsWith("imports/knowledge/") ||
        current.some((hit) => hit.path === page.path && hit.text === page.text),
    );
  }).pipe(Effect.provide(context));
});

export const readAutoMemory = Effect.fn("McpGateway.readAutoMemory")(function* (
  threadId: ThreadId,
  credentialId: string,
  query: string,
) {
  const deliver = yield* lookupAutoMemory(threadId, credentialId, query);
  if (deliver) return yield* deliver;
});

export const recordAutoMemory = Effect.fn("McpGateway.recordAutoMemory")(function* (
  threadId: ThreadId,
  credentialId: string,
  messageId: MessageId,
  text: string,
) {
  if (!learningAction(text)) return skip;
  const mode = yield* learningMode;
  const kind = learningAction(text, mode);
  if (!kind) return skip;
  const session = yield* autoMemoryScope(threadId, credentialId);
  if ("status" in session) return session;
  if (kind === "create") return yield* session.dispatch({ operation: "write", messageId, text });
  return yield* projectMemory(session.scope, suggestion(text), {
    messageId,
    instance: session.instance,
  });
});

function suggestion(text: string) {
  return {
    kind: "propose",
    path: learningPath(text).replace("learnings/", "notes/learning-"),
    body: text,
    layer: learningLayer(text),
  } as const;
}

function directUser(
  message: OrchestrationV2ConversationMessage | undefined,
  threadId: ThreadId,
): message is OrchestrationV2ConversationMessage {
  return (
    !!message &&
    message.threadId === threadId &&
    message.createdBy === "user" &&
    message.role === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.scheduledTaskId &&
    !message.delegatedCompletion &&
    !message.workflowScript &&
    !message.streaming
  );
}

type Action = OwnedMemoryRequest["action"];
function matchesIntent(action: Action, text: string) {
  switch (action.kind) {
    case "propose":
    case "create":
    case "edit": {
      const verb = { propose: "propor", create: "criar", edit: "editar" }[action.kind];
      const payload = `${action.path}${action.kind === "edit" ? " " + action.revision : ""}\n${action.body}`;
      return text === `Memory ${action.kind}: ${payload}` || text === `Memória ${verb}: ${payload}`;
    }
    case "delete":
      return (
        text === `Confirm memory deletion: ${action.path} ${action.revision}` ||
        text === `Confirmo excluir memória: ${action.path} ${action.revision}`
      );
    case "knowledge": {
      if (action.command.kind !== "revoke") return false;
      const { grantId } = action.command;
      return (
        text === `Revoke Claude memory: ${grantId}` ||
        text === `Revogar memória do Claude: ${grantId}`
      );
    }
    default:
      return false;
  }
}

export const projectMemory = Effect.fn("McpGateway.projectMemory")(function* (
  scope: McpThreadInvocationScope,
  input: Action | { readonly kind: "suggest" },
  origin?: RunId | null | { readonly messageId: MessageId; readonly instance: Instance },
) {
  const { threadId, projectId } = scope.thread;
  const denied = { status: "denied" } as const;
  if (!projectId) return denied;
  const store = yield* ProjectionStoreV2;
  let action: Action;
  if (input.kind === "suggest") {
    if (!origin || typeof origin !== "string") return denied;
    const message = yield* store
      .getRunMessage(threadId, origin)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (
      !directUser(message, threadId) ||
      learningAction(message.text, yield* learningMode) !== "propose"
    )
      return denied;
    action = suggestion(message.text);
  } else action = input;
  // Agents list Claude Code memory and revoke its binding; only the person confirms or imports.
  const knowledgeReach =
    action.kind === "claudeMemoryCandidates" ||
    (action.kind === "knowledge" &&
      action.selection.source === "claude" &&
      action.command.kind === "revoke");
  if ((action.kind === "knowledge" || action.kind === "knowledgeSources") && !knowledgeReach)
    return denied;
  const memory = yield* Effect.serviceOption(OwnedMemory);
  if (Option.isNone(memory)) return yield* memoryUnavailable(action.kind, "runtime");
  const captured = yield* captureMemory;
  const automatic = typeof origin === "object" && origin !== null ? origin : undefined;
  if (!captured) return yield* memoryUnavailable(action.kind, "runtime");
  if (automatic && automatic.instance !== captured.instance) return denied;
  const { instance, instanceId } = captured;
  const services = yield* Effect.context<McpProviderSessions | McpSessionRegistry>();
  const authorize = Effect.gen(function* () {
    const thread = yield* store.findThread(threadId);
    if (
      !thread ||
      thread.deletedAt !== null ||
      thread.projectId !== projectId ||
      thread.providerInstanceId !== scope.thread.providerInstanceId ||
      thread.id !== threadId
    )
      return false;
    if (automatic || input.kind === "suggest") {
      if (!automatic && (yield* store.getThreadShell(threadId))?.activeRunId !== origin)
        return false;
      const message = automatic
        ? (yield* store.getMessagesById(threadId, [automatic.messageId])).get(automatic.messageId)
        : typeof origin === "string"
          ? yield* store.getRunMessage(threadId, origin)
          : undefined;
      if (
        !directUser(message, threadId) ||
        action.kind !== "propose" ||
        action.body !== message.text ||
        action.path !== suggestion(message.text).path ||
        action.layer !== suggestion(message.text).layer ||
        learningAction(message.text, yield* learningMode) !== "propose"
      )
        return false;
      return (
        (yield* gatewayMemoryAccess(
          scope,
          instance,
          { operation: "propose", instanceId, projectId, text: message.text },
          { instanceId, projectId, threadId, source: "user", kind: "request", text: message.text },
        )) === "propose"
      );
    }
    if (
      action.kind !== "page" &&
      action.kind !== "history" &&
      action.kind !== "search" &&
      action.kind !== "claudeMemoryCandidates"
    ) {
      if (
        !origin ||
        typeof origin !== "string" ||
        (yield* store.getThreadShell(threadId))?.activeRunId !== origin
      )
        return false;
      const message = yield* store.getRunMessage(threadId, origin);
      if (!directUser(message, threadId) || !matchesIntent(action, message.text)) return false;
    }
    return (
      (yield* gatewayMemoryAccess(scope, instance, {
        operation: "read",
        projectId,
        instanceId,
      })) === "context-only"
    );
  }).pipe(
    Effect.provide(services),
    Effect.orElseSucceed(() => false),
  );
  const knowledge = knowledgeReach
    ? Option.getOrUndefined(yield* Effect.serviceOption(ImportedMemory))?.knowledge?.(scope)
    : undefined;
  if (knowledgeReach && !knowledge) return yield* memoryUnavailable(action.kind, "runtime");
  return yield* manageMemory(
    {
      actor: `thread:${threadId}`,
      getInstance: memory.value.getInstance,
      authorize: () => authorize,
      ...(knowledge ? { knowledge } : {}),
    },
    { scope: { kind: "project", projectId }, action },
  );
});
