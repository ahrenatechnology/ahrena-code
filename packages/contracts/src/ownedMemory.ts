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
// Global is read from every project; a project layer only from its own project.
export const OwnedMemoryLayer = Schema.Literals(["global", "project"]);
export type OwnedMemoryLayer = typeof OwnedMemoryLayer.Type;
const layer = Schema.optionalKey(OwnedMemoryLayer);
export const OwnedMemoryToolInput = {
  search: Schema.Struct({ query, layer }),
  read: Schema.Struct({ path, layer }),
  history: Schema.Struct({ path, query: Schema.optionalKey(query), layer }),
  propose: Schema.Struct({
    path: Schema.optionalKey(note),
    body: Schema.optionalKey(proposal.body),
    layer,
  }),
  create: Schema.Struct({ path: note, body, layer }),
  edit: Schema.Struct({ path: note, body, revision, layer }),
  delete: Schema.Struct({ path: note, revision, layer }),
  claudeRevoke: Schema.Struct({ grantId: revision }),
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
const category = Schema.Literals([
  "decision",
  "architecture",
  "correction",
  "preference",
  "lesson",
]);
const binding = TrimmedNonEmptyString.check(Schema.isMaxLength(4096));
// How far an import got: documents for a source that pages by offset, pages for one that pages by token.
const importPosition = {
  cursor: NonNegativeInt,
  resumeAt: Schema.optionalKey(NonNegativeInt),
  batch: NonNegativeInt,
};
export const knowledgeSourceNames = [
  "ahrena",
  "git",
  "adr",
  "github-issue",
  "github-pr",
  "github-discussion",
  "linear",
  "claude",
  "codex",
] as const;
const knowledgeSelection = Schema.Struct({
  source: Schema.Literals(knowledgeSourceNames),
  from: NonNegativeInt,
  to: NonNegativeInt,
  provider: Schema.Literal("local"),
  destination: Schema.Literal("project"),
  categories: Schema.Array(category).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
});
export const KnowledgeAction = Schema.Struct({
  kind: Schema.Literal("knowledge"),
  selection: knowledgeSelection,
  command: Schema.Union([
    Schema.Struct({ kind: Schema.Literals(["cancel", "resume"]) }),
    Schema.Struct({
      kind: Schema.Literal("preview"),
      account: Schema.optionalKey(binding),
      directory: Schema.optionalKey(binding),
    }),
    Schema.Struct({
      kind: Schema.Literal("start"),
      confirmed: Schema.Literal(true),
      digest,
      account: Schema.optionalKey(binding),
      directory: Schema.optionalKey(binding),
      activate: Schema.optionalKey(Schema.Literal(true)),
    }),
    Schema.Struct({ kind: Schema.Literal("status"), afterId: Schema.optionalKey(NonNegativeInt) }),
    Schema.Struct({ kind: Schema.Literal("revoke"), grantId: revision }),
    Schema.Struct({
      kind: Schema.Literal("review"),
      id: NonNegativeInt,
      decision: Schema.Literals(["accept", "reject"]),
      edit: Schema.optionalKey(title),
    }),
  ]),
});
export type KnowledgeAction = typeof KnowledgeAction.Type;
export const OwnedMemoryRequest = Schema.Struct({
  scope,
  action: Schema.Union([
    KnowledgeAction,
    Schema.Struct({ kind: Schema.Literal("knowledgeSources") }),
    Schema.Struct({ kind: Schema.Literal("claudeMemoryCandidates") }),
    Schema.Struct({ kind: Schema.Literal("maintenance"), dryRun: Schema.Boolean, layer }),
    Schema.Struct({ kind: Schema.Literal("pages"), layer }),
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
      layer,
    }),
    Schema.Struct({
      kind: Schema.Literal("search"),
      query,
      layer,
    }),
    Schema.Struct({ kind: Schema.Literals(["page", "relations"]), path, layer }),
    Schema.Struct({
      kind: Schema.Literal("history"),
      path,
      query: Schema.optionalKey(query),
      layer,
    }),
    Schema.Struct({ kind: Schema.Literal("propose"), ...proposal, layer }),
    Schema.Struct({ kind: Schema.Literal("create"), path: note, body, layer }),
    Schema.Struct({ kind: Schema.Literal("edit"), path: note, body, revision, layer }),
    Schema.Struct({
      kind: Schema.Literal("delete"),
      path: note,
      revision,
      confirmed: Schema.Literal(true),
      layer,
    }),
    Schema.Struct({ kind: Schema.Literal("preview"), body, layer }),
    Schema.Struct({
      kind: Schema.Literal("import"),
      body,
      digest,
      confirmed: Schema.Literal(true),
      layer,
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
    status: Schema.Literal("knowledgeSources"),
    sources: Schema.Array(
      Schema.Struct({
        selection: knowledgeSelection,
        grantId: revision,
        generation: NonNegativeInt,
        phase: Schema.Literals(["running", "paused", "failed", "cancelled", "complete"]),
        ...importPosition,
      }),
    ).check(Schema.isMaxLength(knowledgeSourceNames.length)),
  }),
  // Discovered Claude Code memory directories; never their contents.
  Schema.Struct({
    status: Schema.Literal("claudeMemoryCandidates"),
    candidates: Schema.Array(
      Schema.Struct({
        account: binding,
        directory: binding,
        bound: Schema.Boolean,
        grantId: Schema.optionalKey(revision),
      }),
    ).check(Schema.isMaxLength(32)),
  }),
  Schema.Struct({
    status: Schema.Literal("knowledgePreview"),
    digest,
    account: Schema.NullOr(binding),
    directory: Schema.NullOr(binding),
  }),
  Schema.Struct({
    status: Schema.Literal("knowledgeProgress"),
    grantId: revision,
    generation: NonNegativeInt,
    phase: Schema.Literals(["running", "paused", "failed", "cancelled", "complete", "revoked"]),
    ...importPosition,
    skipped: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          reference: digest,
          limit: Schema.Literals(["rate_limit", "quota", "run_budget", "permission"]),
          skippedAt: NonNegativeInt,
        }),
      ).check(Schema.isMaxLength(100)),
    ),
    nextAfterId: Schema.optionalKey(NonNegativeInt),
    pending: Schema.Array(
      Schema.Struct({
        id: NonNegativeInt,
        reference: digest,
        fingerprint: digest,
        author: digest,
        occurredAt: NonNegativeInt,
        summary: title,
        category,
        relation: Schema.Literals(["current", "conflict", "superseded"]),
      }),
    ).check(Schema.isMaxLength(100)),
  }),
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
    layer,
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
    proposals: Schema.Array(Schema.Struct({ ...proposal, author: digest, revision, layer })).check(
      Schema.isMaxLength(10),
    ),
  }),
  Schema.Struct({ status: Schema.Literal("full") }),
  Schema.Struct({
    status: Schema.Literals([
      "denied",
      "unsupported",
      "notConnected",
      "missing",
      "conflict",
      "duplicate",
      "ready",
    ]),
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
    hits: Schema.Array(Schema.Struct({ path, title, revision, layer })).check(
      Schema.isMaxLength(20),
    ),
  }),
  Schema.Struct({
    status: Schema.Literal("page"),
    path,
    layer,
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
    layer,
    edges: Schema.Array(
      Schema.Struct({ path, direction: Schema.Literals(["link", "backlink"]) }),
    ).check(Schema.isMaxLength(50)),
    truncated: Schema.Boolean,
  }),
  Schema.Struct({
    status: Schema.Literal("preview"),
    path,
    layer,
    body,
    digest,
    duplicate: Schema.Boolean,
  }),
  Schema.Struct({ status: Schema.Literals(["saved", "deleted"]), path, revision, layer }),
]);
export type OwnedMemoryResult = typeof OwnedMemoryResult.Type;
