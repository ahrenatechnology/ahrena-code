// oxlint-disable-next-line effecttsgo/node-builtin-import -- Match the existing project coordinate and content hashes.
import * as NodeCrypto from "node:crypto";
import { OwnedMemoryResult, OwnedMemoryRequest, type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Instance, OwnedMemory } from "./OwnedMemory.ts";
import { ownedMemoryScope } from "./ownedMemoryScope.ts";

interface Service extends Pick<OwnedMemory["Service"], "getInstance"> {
  readonly authorize: (projectId: ProjectId) => Effect.Effect<boolean>;
  readonly actor: string;
}
const hash = (text: string) => NodeCrypto.hash("sha256", text, "hex");
const envelope = Schema.decodeUnknownOption(
  Schema.Struct({
    content: Schema.Tuple([Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })]),
    isError: Schema.optionalKey(Schema.Literal(false)),
  }),
);
const pageFields = { path: Schema.String, page_id: Schema.String.check(Schema.isUUID()) };
const pageSchema = Schema.Struct({
  ...pageFields,
  title: Schema.String,
  body: Schema.String,
  truncated: Schema.Literal(false),
  frontmatter: Schema.Struct({ tags: Schema.optionalKey(Schema.Array(Schema.String)) }),
});
const related = Schema.Struct({
  ...pageFields,
  related: Schema.Array(
    Schema.Struct({
      workspace: Schema.String,
      project: Schema.String,
      path: Schema.String,
      depth: Schema.Literal(1),
      direction: Schema.Literals(["link", "backlink"]),
    }),
  ),
});
const hits = Schema.Struct({
  hits: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      path: Schema.String,
      title: Schema.String,
      scope: Schema.optionalKey(Schema.Never),
      workspace: Schema.optionalKey(Schema.String),
      project: Schema.optionalKey(Schema.String),
    }),
  ).check(Schema.isMaxLength(20)),
});
const briefing = Schema.Struct({
  scope: Schema.Struct({ workspace: Schema.String, project: Schema.String }),
  counts: Schema.Struct({
    pages_latest: Schema.Number,
    pages_all: Schema.Number,
    sessions: Schema.Number,
    observations: Schema.Number,
  }),
});
const saved = Schema.Struct(pageFields);
const deleted = Schema.Struct({ path: Schema.String, deleted: Schema.Literal(true) });
const decodePage = Schema.decodeOption(Schema.fromJsonString(pageSchema));
const decodeRelated = Schema.decodeOption(Schema.fromJsonString(related));
const decodeBriefing = Schema.decodeOption(Schema.fromJsonString(briefing));
const decodeHits = Schema.decodeOption(Schema.fromJsonString(hits));
const decodeSaved = Schema.decodeOption(Schema.fromJsonString(saved));
const decodeDeleted = Schema.decodeOption(Schema.fromJsonString(deleted));
const validate = Schema.decodeUnknownEffect(OwnedMemoryResult);

const visible = (path: string) => path.startsWith("notes/") || path.startsWith("learnings/");
function scopedTools(instance: Instance, projectId: ProjectId, allowed: Effect.Effect<boolean>) {
  const coordinates = ownedMemoryScope(projectId);
  const call = Effect.fnUntraced(function* <A>(
    name: string,
    args: Readonly<Record<string, unknown>>,
    decode: (text: string) => Option.Option<A>,
  ) {
    if (!(yield* allowed)) return yield* Effect.fail("denied" as const);
    const value = yield* instance.callTool(name, args);
    const result = envelope(value);
    if (Option.isNone(result)) return yield* Effect.fail("unavailable" as const);
    const decoded = decode(result.value.content[0].text);
    if (Option.isNone(decoded)) return yield* Effect.fail("unavailable" as const);
    return decoded.value;
  });
  const read = Effect.fnUntraced(function* (path: string) {
    const page = yield* call(
      "memory_read_page",
      { ...coordinates, path, include_related: false, max_chars: 64000 },
      decodePage,
    );
    if (page.path !== path) return yield* Effect.fail("unavailable" as const);
    return page;
  });
  return { coordinates, call, read };
}
type Tools = ReturnType<typeof scopedTools>;
type Action = OwnedMemoryRequest["action"];
function provenance(page: typeof pageSchema.Type) {
  const tags = page.frontmatter.tags ?? [];
  const actor = (prefix: string) =>
    tags.find((tag) => tag.startsWith(prefix))?.slice(prefix.length) ?? null;
  return {
    origin: tags.includes("origin-markdown")
      ? "markdown"
      : tags.includes("origin-manual")
        ? "manual"
        : "unknown",
    author: actor("author-"),
    editor: actor("editor-"),
  };
}
const change = Effect.fnUntraced(function* (
  tools: Tools,
  action: Extract<Action, { kind: "create" | "edit" | "delete" | "preview" | "import" }>,
  actor: string,
) {
  const { coordinates, call, read } = tools;
  const digest = "body" in action ? hash(action.body) : "";
  const path = "path" in action ? action.path : `notes/markdown-${digest}.md`;
  const target = { ...coordinates, path };
  if (action.kind === "preview") {
    const existing = yield* read(path).pipe(
      Effect.catchIf(
        (e) => e === "page_not_found",
        () => Effect.succeed(null),
      ),
    );
    return yield* validate({
      status: "preview",
      path,
      body: action.body,
      digest,
      duplicate: existing !== null,
    });
  }
  if (action.kind === "import" && action.digest !== digest)
    return yield* Effect.fail("conflict" as const);
  if (action.kind === "delete") {
    const result = yield* call(
      "memory_delete_page",
      { ...target, expected_page_id: action.revision },
      decodeDeleted,
    );
    if (result.path !== path) return yield* Effect.fail("unavailable" as const);
    return yield* validate({ status: "deleted", path, revision: action.revision });
  }
  let tags = [`author-${actor}`, action.kind === "import" ? "origin-markdown" : "origin-manual"];
  if (action.kind === "edit") {
    const previous = yield* read(path);
    if (previous.page_id !== action.revision) return yield* Effect.fail("conflict" as const);
    tags = (previous.frontmatter.tags ?? []).filter((tag) => !tag.startsWith("editor-"));
  }
  const condition =
    action.kind === "edit" ? { expected_page_id: action.revision } : { create_only: true };
  const result = yield* call(
    "memory_write_page",
    { ...target, ...condition, body: action.body, tags: [...tags, `editor-${actor}`] },
    decodeSaved,
  );
  if (result.path !== path) return yield* Effect.fail("unavailable" as const);
  return yield* validate({ status: "saved", path, revision: result.page_id });
});
const execute = Effect.fnUntraced(function* (tools: Tools, action: Action, actor: string) {
  const { coordinates, call, read } = tools;
  switch (action.kind) {
    case "health":
      return yield* validate({ status: "ready" });
    case "overview": {
      const { scope, counts } = yield* call(
        "memory_briefing",
        { ...coordinates, recent_pages_limit: 1 },
        decodeBriefing,
      );
      if (scope.workspace !== coordinates.workspace || scope.project !== coordinates.project)
        return yield* Effect.fail("unavailable" as const);
      return yield* validate({
        status: "overview",
        pages: counts.pages_latest,
        versions: counts.pages_all,
        sessions: counts.sessions,
        observations: counts.observations,
      });
    }
    case "pages":
    case "search": {
      const result =
        action.kind === "pages"
          ? yield* call("memory_recent", { ...coordinates, limit: 20 }, decodeHits)
          : yield* call(
              "memory_query",
              { scopes: [coordinates], global: false, query: action.query, limit: 20 },
              decodeHits,
            );
      return yield* validate({
        status: "hits",
        hits: result.hits
          .filter(
            (hit) =>
              visible(hit.path) &&
              ((hit.workspace === undefined && hit.project === undefined) ||
                (hit.workspace === coordinates.workspace && hit.project === coordinates.project)),
          )
          .map(({ path, id, title }) => ({ path, revision: id, title })),
      });
    }
    case "page": {
      const page = yield* read(action.path);
      return yield* validate({
        status: "page",
        path: page.path,
        title: page.title,
        revision: page.page_id,
        body: page.body,
        ...provenance(page),
      });
    }
    case "relations": {
      const page = yield* call(
        "memory_read_page",
        {
          ...coordinates,
          path: action.path,
          include_related: true,
          related_depth: 1,
          max_chars: 64000,
        },
        decodeRelated,
      );
      if (page.path !== action.path) return yield* Effect.fail("unavailable" as const);
      const local = page.related.filter(
        (edge) =>
          visible(edge.path) &&
          edge.workspace === coordinates.workspace &&
          edge.project === coordinates.project,
      );
      return yield* validate({
        status: "relations",
        path: action.path,
        edges: local.slice(0, 50).map(({ direction, path }) => ({ direction, path })),
        truncated: local.length > 50,
      });
    }
    case "create":
    case "edit":
    case "delete":
    case "preview":
    case "import":
      return yield* change(tools, action, actor);
    default:
      return yield* validate({ status: "unsupported" });
  }
});
const validRequest = Schema.is(OwnedMemoryRequest);
const unavailable = Effect.fnUntraced(function* (
  operation: Action["kind"],
  category: "runtime" | "response",
) {
  const correlationId = NodeCrypto.randomUUID();
  yield* Effect.logWarning("memory.management-unavailable", { operation, category, correlationId });
  return { status: "unavailable", correlationId } as const;
});
function failure(action: Action, error: unknown): Effect.Effect<OwnedMemoryResult> {
  switch (error) {
    case "denied":
      return Effect.succeed({ status: "denied" });
    case "page_not_found":
    case "query_scope_not_found":
      return Effect.succeed({ status: "missing" });
    case "conflict":
      return Effect.succeed({ status: "conflict" });
    case "precondition_failed":
      return Effect.succeed({
        status: action.kind === "create" || action.kind === "import" ? "duplicate" : "conflict",
      });
    default:
      return unavailable(action.kind, "response");
  }
}
export const manageMemory = Effect.fn("OwnedMemory.manage")(function* (
  service: Service,
  { scope, action }: OwnedMemoryRequest,
) {
  if (!validRequest({ scope, action }) || scope.kind !== "project" || !service.actor.trim())
    return { status: "denied" } as const;
  if ("path" in action && !visible(action.path)) return { status: "denied" } as const;
  const { projectId } = scope;
  if (!(yield* service.authorize(projectId))) return { status: "denied" } as const;
  const instance = Option.getOrUndefined(yield* service.getInstance);
  if (!instance) return yield* unavailable(action.kind, "runtime");
  const allowed = Effect.gen(function* () {
    return (
      (yield* service.authorize(projectId)) &&
      Option.getOrUndefined(yield* service.getInstance) === instance
    );
  });
  const tools = scopedTools(instance, projectId, allowed);
  const result = yield* execute(tools, action, hash(service.actor)).pipe(
    Effect.catch((error) => failure(action, error)),
  );
  return (yield* allowed) ? result : ({ status: "denied" } as const);
});
