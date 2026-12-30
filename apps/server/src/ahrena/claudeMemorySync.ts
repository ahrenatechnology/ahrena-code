// oxlint-disable effecttsgo/node-builtin-import -- Stable local source identity and opaque diagnostics.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Instance, OwnedMemory } from "./OwnedMemory.ts";
import {
  CLAUDE_MEMORY_RANKS,
  importClaudeMemory,
  type ClaudeMemoryImport,
} from "./claudeMemoryImport.ts";
import { ownedMemoryScope } from "./ownedMemoryScope.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const maxChars = 64_000;
const envelope = Schema.decodeUnknownOption(
  Schema.Struct({
    content: Schema.Tuple([Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })]),
    isError: Schema.optional(Schema.Literal(false)),
  }),
);
const version = { path: Schema.String, page_id: Schema.String.check(Schema.isUUID()) };
const decodeWrite = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct(version)));
const decodeRead = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...version,
      body: Schema.String,
      truncated: Schema.Literal(false),
    }),
  ),
);
type SyncOwner = ClaudeMemoryImport["owner"] & { readonly providerInstanceId: ProviderInstanceId };
type Service = Pick<OwnedMemory["Service"], "getInstance">;
type Target = ReturnType<typeof ownedMemoryScope> & { readonly path: string };
// `keep` writes nothing and lists only the entries already imported.
type Mode = "create-only" | "refresh" | "keep";
type Operation = "source" | "read" | "write";
type Failure = { readonly operation: Operation; readonly correlationId: string };

function session(service: Service, client: Instance) {
  const check = Effect.gen(function* () {
    const current = yield* service.getInstance;
    if (Option.isNone(current) || current.value !== client)
      return yield* Effect.fail("revoked" as const);
  });
  const call = Effect.fnUntraced(function* (name: string, args: Readonly<Record<string, unknown>>) {
    yield* check;
    const response = yield* Effect.result(client.callTool(name, args));
    yield* check;
    return response;
  });
  return { check, call };
}

function text(value: unknown): string {
  const decoded = envelope(value);
  return Option.isSome(decoded) ? decoded.value.content[0].text : "";
}

const readPage = Effect.fnUntraced(function* (
  call: ReturnType<typeof session>["call"],
  target: Target,
) {
  const response = yield* call("memory_read_page", {
    ...target,
    include_related: false,
    max_chars: maxChars,
  });
  if (Result.isFailure(response)) return response.failure === "page_not_found" ? null : undefined;
  const decoded = decodeRead(text(response.success));
  return Option.isSome(decoded) && decoded.value.path === target.path ? decoded.value : undefined;
});

const syncPage = Effect.fnUntraced(function* (
  call: ReturnType<typeof session>["call"],
  target: Target,
  source: { readonly owners: readonly string[]; readonly body: string },
  mode: Mode,
) {
  const { owners, body } = source;
  if (Array.from(body).length > maxChars) return "source" as const;
  const page = mode === "create-only" ? null : yield* readPage(call, target);
  if (page === undefined || (page !== null && !owners.some((owner) => page.body.startsWith(owner))))
    return "read" as const;
  if (mode === "keep") return page === null ? ("absent" as const) : undefined;
  if (page?.body === body) return;
  const condition = page === null ? { create_only: true } : { expected_page_id: page.page_id };
  const response = yield* call("memory_write_page", { ...target, body, ...condition });
  if (Result.isSuccess(response)) {
    const saved = decodeWrite(text(response.success));
    if (Option.isNone(saved) || saved.value.path !== target.path) return "write" as const;
    return;
  }
  if (response.failure !== "precondition_failed") return "write" as const;
  // A concurrent writer may have already imported the same version. Never retry the write.
  const winner = yield* readPage(call, target);
  if (winner?.body !== body) return "write" as const;
});

const sync = Effect.fn("ClaudeMemory.sync")(function* (
  service: Service,
  owner: SyncOwner,
  directory: string,
  mode: Mode,
) {
  const { instanceId, projectId, providerInstanceId } = owner;
  if (!providerInstanceId || providerInstanceId.trim() !== providerInstanceId)
    return yield* Effect.fail("revoked" as const);
  const current = yield* service.getInstance;
  if (Option.isNone(current) || current.value.instanceId !== instanceId)
    return yield* Effect.fail("revoked" as const);
  const { check, call } = session(service, current.value);
  const source = yield* Effect.promise(() =>
    importClaudeMemory({ instanceId, projectId }, directory),
  );
  yield* check;
  const scope = ownedMemoryScope(projectId);
  const failures: Failure[] = source.failures.map(({ correlationId }) => ({
    operation: "source",
    correlationId,
  }));
  const paths = new Set<string>();
  if (source.complete) {
    // The importer has verified the resolved index path against realpath.
    const root = NodePath.resolve(directory);
    const sourceId = NodeCrypto.hash(
      "sha256",
      encodeJson([projectId, providerInstanceId, root]),
      "hex",
    );
    for (const entry of source.entries.values()) {
      const relative = NodePath.relative(root, entry.sourcePath).split(NodePath.sep).join("/");
      const path =
        "imports/claude/" +
        NodeCrypto.hash("sha256", encodeJson([sourceId, relative]), "hex") +
        ".md";
      // A page under any rank is still this entry's, so a changed type re-ranks it in place.
      const header = (rank: string) =>
        encodeJson({ source: "claude", sourceId, path: relative, rank }) + "\n\n";
      const operation = yield* syncPage(
        call,
        { ...scope, path },
        { owners: CLAUDE_MEMORY_RANKS.map(header), body: header(entry.rank) + entry.content },
        mode,
      );
      if (operation === "absent") continue;
      if (operation) failures.push({ operation, correlationId: NodeCrypto.randomUUID() });
      else paths.add(path);
    }
  }
  for (const { operation, correlationId } of failures) {
    yield* Effect.logWarning("Claude memory import failed", {
      operation,
      owner: scope.project,
      correlationId,
    });
  }
  yield* check;
  const ready = source.complete && failures.length === 0;
  if (!ready) paths.clear();
  return { failures, ready, paths };
});

export function syncClaudeMemory(
  service: Service,
  owner: SyncOwner,
  directory: string,
  mode: Mode = "refresh",
): Effect.Effect<
  Option.Option<{
    readonly failures: readonly Failure[];
    readonly ready: boolean;
    readonly paths: ReadonlySet<string>;
  }>
> {
  return Effect.option(sync(service, owner, directory, mode));
}
