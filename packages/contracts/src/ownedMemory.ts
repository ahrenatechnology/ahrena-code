import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const path = TrimmedNonEmptyString.check(
  Schema.isMaxLength(240),
  Schema.isPattern(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.md$/),
);
const note = path.check(Schema.isPattern(/^notes\//));
const body = Schema.String.check(Schema.isMaxLength(64000), Schema.isPattern(/\S/));
const revision = Schema.String.check(Schema.isUUID());
const title = Schema.String.check(Schema.isMaxLength(512));
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const proposal = { path: note, body: body.check(Schema.isMaxLength(8000)) };
const query = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export const OwnedMemoryToolInput = {
  search: Schema.Struct({ query }),
  read: Schema.Struct({ path }),
  history: Schema.Struct({ path, query: Schema.optionalKey(query) }),
  propose: Schema.Struct({
    path: Schema.optionalKey(note),
    body: Schema.optionalKey(proposal.body),
  }),
  create: Schema.Struct({ path: note, body }),
  edit: Schema.Struct({ path: note, body, revision }),
  delete: Schema.Struct({ path: note, revision }),
};
const scope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("personal") }),
  Schema.Struct({
    kind: Schema.Literal("project"),
    projectId: ProjectId.check(Schema.isMaxLength(256)),
  }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    agentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  }),
]);
export const OwnedMemoryRequest = Schema.Struct({
  scope,
  action: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("maintenance"), dryRun: Schema.Boolean }),
    Schema.Struct({ kind: Schema.Literal("pages") }),
    Schema.Struct({
      kind: Schema.Literals([
        "overview",
        "health",
        "sessions",
        "agents",
        "retrieval",
        "delivery",
        "suggestions",
      ]),
    }),
    Schema.Struct({
      kind: Schema.Literal("search"),
      query,
    }),
    Schema.Struct({ kind: Schema.Literals(["page", "relations"]), path }),
    Schema.Struct({ kind: Schema.Literal("history"), path, query: Schema.optionalKey(query) }),
    Schema.Struct({ kind: Schema.Literal("propose"), ...proposal }),
    Schema.Struct({ kind: Schema.Literal("create"), path: note, body }),
    Schema.Struct({ kind: Schema.Literal("edit"), path: note, body, revision }),
    Schema.Struct({
      kind: Schema.Literal("delete"),
      path: note,
      revision,
      confirmed: Schema.Literal(true),
    }),
    Schema.Struct({ kind: Schema.Literal("preview"), body }),
    Schema.Struct({
      kind: Schema.Literal("import"),
      body,
      digest,
      confirmed: Schema.Literal(true),
    }),
    Schema.Struct({
      kind: Schema.Literal("review"),
      revision,
      decision: Schema.Literals(["accept", "reject"]),
    }),
  ]),
});
export type OwnedMemoryRequest = typeof OwnedMemoryRequest.Type;
export const OwnedMemoryResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("maintenance"),
    dryRun: Schema.Boolean,
    candidates: NonNegativeInt,
    observationsPrunable: NonNegativeInt,
    observationsPruned: NonNegativeInt,
    hardDeleted: NonNegativeInt,
  }),
  Schema.Struct({
    status: Schema.Literal("activity"),
    retention: Schema.Literal("runtime"),
    source: Schema.Literal("auto"),
    stage: Schema.Literals(["retrieval", "adapterAccepted"]),
    events: Schema.Array(
      Schema.Struct({
        lookupId: revision,
        at: NonNegativeInt,
        pageCount: NonNegativeInt.check(Schema.isLessThanOrEqualTo(3)),
      }),
    ).check(Schema.isMaxLength(20)),
  }),
  Schema.Struct({
    status: Schema.Literal("history"),
    coverage: Schema.Literal("matches"),
    path,
    versions: Schema.Array(Schema.Struct({ revision, title, superseded: Schema.Boolean })).check(
      Schema.isMaxLength(20),
    ),
  }),
  Schema.Struct({
    status: Schema.Literal("proposed"),
    revision,
    retention: Schema.Literal("runtime"),
  }),
  Schema.Struct({ status: Schema.Literal("rejected"), revision }),
  Schema.Struct({
    status: Schema.Literal("suggestions"),
    retention: Schema.Literal("runtime"),
    proposals: Schema.Array(Schema.Struct({ ...proposal, author: digest, revision })).check(
      Schema.isMaxLength(10),
    ),
  }),
  Schema.Struct({ status: Schema.Literal("full") }),
  Schema.Struct({
    status: Schema.Literals(["denied", "unsupported", "missing", "conflict", "duplicate", "ready"]),
  }),
  Schema.Struct({ status: Schema.Literal("unavailable"), correlationId: revision }),
  Schema.Struct({
    status: Schema.Literal("overview"),
    pages: NonNegativeInt,
    versions: NonNegativeInt,
    sessions: NonNegativeInt,
    observations: NonNegativeInt,
  }),
  Schema.Struct({
    status: Schema.Literal("hits"),
    hits: Schema.Array(Schema.Struct({ path, title, revision })).check(Schema.isMaxLength(20)),
  }),
  Schema.Struct({
    status: Schema.Literal("page"),
    path,
    title,
    body,
    revision,
    origin: Schema.Literals(["manual", "markdown", "proposal", "unknown"]),
    author: Schema.NullOr(digest),
    editor: Schema.NullOr(digest),
  }),
  Schema.Struct({
    status: Schema.Literal("relations"),
    path,
    edges: Schema.Array(
      Schema.Struct({ path, direction: Schema.Literals(["link", "backlink"]) }),
    ).check(Schema.isMaxLength(50)),
    truncated: Schema.Boolean,
  }),
  Schema.Struct({
    status: Schema.Literal("preview"),
    path,
    body,
    digest,
    duplicate: Schema.Boolean,
  }),
  Schema.Struct({ status: Schema.Literals(["saved", "deleted"]), path, revision }),
]);
export type OwnedMemoryResult = typeof OwnedMemoryResult.Type;
