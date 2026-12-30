import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const sources = [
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
const categories = ["decision", "architecture", "correction", "preference", "lesson"] as const;
const relations = ["current", "conflict", "superseded"] as const;
const limits = ["rate_limit", "quota", "run_budget", "permission"] as const;
export type ImportLimit = (typeof limits)[number];

export interface ImportScope {
  readonly environmentId: string;
  readonly projectId: string;
  readonly source: (typeof sources)[number];
  readonly origin: string;
}

// The extractor may hold a synopsis in memory. Checkpoints store only its metadata.
export interface Evidence {
  readonly reference: string;
  readonly fingerprint: string;
  readonly exactFingerprint: string;
  readonly author: string;
  readonly occurredAt: number;
  readonly summary: string;
  readonly category: (typeof categories)[number];
  readonly relation: (typeof relations)[number];
}

const filtersSchema = Schema.Struct({
  from: Schema.Int,
  to: Schema.Int,
  categories: Schema.Array(Schema.Literals(categories)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(5),
  ),
});
type Filters = typeof filtersSchema.Type;
export interface SkippedItem {
  readonly reference: string;
  readonly limit: ImportLimit;
}
const encodeFilters = Schema.encodeEffect(Schema.fromJsonString(filtersSchema));
const decodeFilters = Schema.decodeUnknownEffect(Schema.fromJsonString(filtersSchema));

export type ImportChange =
  | {
      readonly kind: "authorize";
      readonly verified: boolean;
      readonly selection: string;
      readonly filters: Filters;
    }
  | {
      readonly kind: "batch";
      readonly cursor: string;
      readonly items: ReadonlyArray<Omit<Evidence, "summary">>;
      readonly complete: boolean;
      readonly skipped?: ReadonlyArray<SkippedItem>;
    }
  | {
      readonly kind: "pause";
      readonly until: number;
      readonly skipped?: ReadonlyArray<SkippedItem>;
    }
  | { readonly kind: "cancel" | "resume" | "fail" }
  | { readonly kind: "revoke"; readonly grantId: string };

interface Progress {
  readonly grantId: string;
  readonly filters: Filters;
  readonly revision: number;
  readonly generation: number;
  readonly selection: string;
  readonly status: "running" | "paused" | "failed" | "cancelled" | "complete" | "revoked";
  readonly cursor: string;
  readonly batch: number;
  readonly resumeAt: number | null;
}

type Review = { readonly actor: string } & (
  | { readonly action: "accept"; readonly edit: string; readonly exactFingerprint: string }
  | { readonly action: "reject" }
);

const digest = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const identifier = (value: string) =>
  typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/u.test(value);
const summary = (value: string) =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= 512 &&
  !/[\r\n]|\b(?:user|assistant|system|developer)\s*:|\b(?:bearer\s+|(?:password|token|api[_ -]?key|secret)\s*[:=])|-----BEGIN|:\/\/|(?:sk-|gh[pousr]_|github_pat_)[\w-]{8,}/iu.test(
    value,
  );
const cursor = (value: string) =>
  typeof value === "string" && value.length > 0 && value.length <= 1024;
const sourceReference = (value: string) =>
  typeof value === "string" && /^[\x21-\x7e]{1,512}$/u.test(value);
const invalid = Effect.fail("invalid" as const);
const stale = Effect.fail("stale" as const);
const keys = (scope: ImportScope) =>
  identifier(scope.environmentId) &&
  identifier(scope.projectId) &&
  sources.includes(scope.source) &&
  digest(scope.origin)
    ? Effect.succeed({
        project: JSON.stringify([scope.environmentId, scope.projectId]),
        origin: JSON.stringify([scope.source, scope.origin]),
      })
    : invalid;
const failure = (error: unknown) =>
  error === "invalid" || error === "stale" ? error : ("storage" as const);

function next(current: Progress | undefined, change: ImportChange): Progress | undefined {
  const revision = (current?.revision ?? 0) + 1;
  if (change.kind === "authorize") {
    if (
      change.verified !== true ||
      !digest(change.selection) ||
      !Schema.is(filtersSchema)(change.filters) ||
      change.filters.from < 0 ||
      change.filters.from > change.filters.to ||
      (current && current.status !== "revoked" && current.status !== "complete")
    )
      return;
    return {
      revision,
      generation: revision,
      grantId: SecureRandom.uuidV4Unsafe(),
      selection: change.selection,
      filters: {
        from: change.filters.from,
        to: change.filters.to,
        categories: [...change.filters.categories],
      },
      status: "running",
      cursor: "",
      batch: 0,
      resumeAt: null,
    };
  }
  if (!current || current.status === "revoked") return;
  const settled = { ...current, revision, resumeAt: null };
  if (change.kind === "revoke") return { ...settled, status: "revoked" };
  if (change.kind === "resume" && ["failed", "cancelled", "paused"].includes(current.status))
    return { ...settled, status: "running" };
  if (change.kind === "cancel" && ["running", "paused"].includes(current.status))
    return { ...settled, status: "cancelled" };
  if (current.status !== "running") return;
  if (change.kind === "fail") return { ...settled, status: "failed" };
  if (change.kind === "pause")
    return Number.isSafeInteger(change.until) && change.until >= 0
      ? { ...current, revision, status: "paused", resumeAt: change.until }
      : undefined;
  if (
    change.kind !== "batch" ||
    typeof change.complete !== "boolean" ||
    !cursor(change.cursor) ||
    (change.cursor === current.cursor && !change.complete) ||
    change.items.length > 100
  )
    return;
  return {
    ...current,
    revision,
    status: change.complete ? "complete" : "running",
    cursor: change.cursor,
    batch: current.batch + 1,
  };
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const read = (project: string, origin: string) =>
    sql<
      Omit<Progress, "filters"> & { readonly filters: string }
    >`SELECT revision,generation,grant_id AS grantId,selection,filters,status,cursor,batch,resume_at AS resumeAt
 FROM knowledge_import_events WHERE project=${project} AND origin=${origin} ORDER BY revision DESC LIMIT 1`.pipe(
      Effect.flatMap(([row]) =>
        row
          ? decodeFilters(row.filters).pipe(Effect.map((filters) => ({ ...row, filters })))
          : Effect.undefined,
      ),
    );
  const progress = Effect.fn("KnowledgeImportStore.progress")(function* (scope: ImportScope) {
    const { project, origin } = yield* keys(scope);
    return yield* read(project, origin);
  }, Effect.mapError(failure));
  const advance = Effect.fn("KnowledgeImportStore.advance")(
    function* (scope: ImportScope, expected: number, change: ImportChange) {
      const { project, origin } = yield* keys(scope);
      const current = yield* read(project, origin);
      if ((current?.revision ?? 0) !== expected) return yield* stale;
      if (change.kind === "revoke" && current?.grantId !== change.grantId) return yield* stale;
      const state = next(current, change);
      if (!state) return yield* invalid;
      const recordedAt = yield* Clock.currentTimeMillis;
      yield* sql`INSERT INTO knowledge_import_events(project,origin,revision,generation,grant_id,selection,filters,status,cursor,batch,recorded_at,resume_at)
 VALUES(${project},${origin},${state.revision},${state.generation},${state.grantId},${state.selection},${yield* encodeFilters(state.filters)},${state.status},${state.cursor},${state.batch},${recordedAt},${state.resumeAt})`;
      const skips = "skipped" in change ? (change.skipped ?? []) : [];
      if (skips.length > 100) return yield* invalid;
      for (const item of skips) {
        if (!sourceReference(item.reference) || !limits.includes(item.limit)) return yield* invalid;
        yield* sql`INSERT INTO knowledge_import_skips(project,origin,generation,revision,reference,limit_kind,skipped_at)
 VALUES(${project},${origin},${state.generation},${state.revision},${item.reference},${item.limit},${recordedAt})`;
      }
      if (change.kind === "batch") {
        for (const item of change.items) {
          if (
            !digest(item.reference) ||
            !digest(item.fingerprint) ||
            !digest(item.exactFingerprint) ||
            !digest(item.author) ||
            !categories.includes(item.category) ||
            !relations.includes(item.relation) ||
            !Number.isSafeInteger(item.occurredAt)
          )
            return yield* invalid;
          yield* sql`INSERT INTO knowledge_import_evidence(project,origin,generation,revision,reference,fingerprint,exact_fingerprint,category,relation,author,occurred_at)
 SELECT ${project},${origin},${state.generation},${state.revision},${item.reference},${item.fingerprint},${item.exactFingerprint},${item.category},${item.relation},${item.author},${item.occurredAt}
 WHERE (SELECT fingerprint,exact_fingerprint FROM knowledge_import_evidence WHERE project=${project} AND origin=${origin}
 AND generation=${state.generation} AND reference=${item.reference} ORDER BY id DESC LIMIT 1) IS NOT (${item.fingerprint},${item.exactFingerprint})`;
        }
      }
      return state;
    },
    sql.withTransaction,
    Effect.mapError(failure),
  );
  // A concurrent checkpoint may move the revision, but the grant ID stays bound to the same scope and generation.
  const revoke = Effect.fn("KnowledgeImportStore.revoke")(
    function* (scope: ImportScope, grantId: string) {
      const { project, origin } = yield* keys(scope);
      const current = yield* read(project, origin);
      if (!current || current.grantId !== grantId) return yield* stale;
      if (current.status === "revoked") return current;
      return yield* advance(scope, current.revision, { kind: "revoke", grantId });
    },
    sql.withTransaction,
    Effect.mapError(failure),
  );
  // Only the service can supply additional grants after checking live session permissions.
  const reviewQueue = (project: string, origin: string, grantIds?: readonly string[]) => sql`
 WITH allowed AS (
   SELECT origin,generation FROM knowledge_import_active_grants
   WHERE project=${project} AND ${grantIds === undefined ? sql`origin=${origin}` : grantIds.length ? sql.in("grant_id", grantIds) : sql`0`}
 ), candidates AS (
   SELECT e.* FROM knowledge_import_evidence e JOIN allowed USING(origin,generation)
   WHERE e.project=${project} AND NOT EXISTS (
     SELECT 1 FROM knowledge_import_evidence n WHERE n.project=e.project AND n.origin=e.origin
       AND n.generation=e.generation AND n.reference=e.reference AND n.id>e.id
   )
 ), review_queue AS (
   SELECT p.* FROM candidates p WHERE p.origin=${origin}
   AND NOT EXISTS (SELECT 1 FROM candidates c WHERE c.fingerprint=p.fingerprint AND c.id<p.id)
   AND NOT EXISTS (SELECT 1 FROM knowledge_import_current d JOIN allowed USING(origin,generation)
     WHERE d.project=p.project AND d.fingerprint=p.fingerprint)
 )`;
  const pending = Effect.fn("KnowledgeImportStore.pending")(function* (
    scope: ImportScope,
    after = 0,
    grantIds?: readonly string[],
  ) {
    const { project, origin } = yield* keys(scope);
    return yield* sql<
      Omit<Evidence, "summary"> & {
        readonly id: number;
        readonly generation: number;
        readonly startCursor: string;
      }
    >`${reviewQueue(project, origin, grantIds)} SELECT p.id,p.generation,p.reference,p.fingerprint,p.exact_fingerprint AS exactFingerprint,p.category,p.relation,p.author,p.occurred_at AS occurredAt,b.cursor AS startCursor
 FROM review_queue p JOIN knowledge_import_events b
 ON b.project=p.project AND b.origin=p.origin AND b.revision=p.revision-1 AND b.generation=p.generation
 WHERE p.project=${project} AND p.origin=${origin} AND p.id>${after}

 ORDER BY id LIMIT 100`;
  }, Effect.mapError(failure));
  const decide = Effect.fn("KnowledgeImportStore.decide")(
    function* (scope: ImportScope, id: number, review: Review, grantIds?: readonly string[]) {
      const { project, origin } = yield* keys(scope);
      const edit = review.action === "accept" ? review.edit : undefined;
      if (
        !digest(review.actor) ||
        !["accept", "reject"].includes(review.action) ||
        (review.action === "accept" && (!summary(review.edit) || !digest(review.exactFingerprint)))
      )
        return yield* invalid;
      const rows =
        yield* sql`${reviewQueue(project, origin, grantIds)} INSERT INTO knowledge_import_decisions(evidence_id,project,fingerprint,actor,action,edit,recorded_at)
 SELECT id,project,fingerprint,${review.actor},${review.action},${edit ?? null},${yield* Clock.currentTimeMillis} FROM review_queue
 WHERE project=${project} AND origin=${origin} AND id=${id}
 AND ${review.action === "accept" ? sql`exact_fingerprint=${review.exactFingerprint}` : sql`1`}

 RETURNING evidence_id`;
      if (!rows.length) return yield* stale;
    },
    sql.withTransaction,
    Effect.mapError(failure),
  );
  const history = Effect.fn("KnowledgeImportStore.history")(function* (
    scope: ImportScope,
    before = Number.MAX_SAFE_INTEGER,
  ) {
    const { project, origin } = yield* keys(scope);
    return yield* sql<{
      readonly sequence: number;
      readonly id: number;
      readonly actor: string;
      readonly action: "accept" | "reject";
      readonly edit: string | null;
      readonly recordedAt: number;
      readonly fingerprint: string;
    }>`
 SELECT d.sequence,e.id,d.actor,d.action,d.edit,d.recorded_at AS recordedAt,d.fingerprint FROM knowledge_import_decisions d
 JOIN knowledge_import_evidence e ON e.id=d.evidence_id WHERE d.project=${project} AND e.project=${project} AND e.origin=${origin} AND d.sequence<${before} ORDER BY d.sequence DESC LIMIT 100`;
  }, Effect.mapError(failure));
  // Revoking stops reads, not the person's acceptances: every generation counts, newest decision per fingerprint.
  const approved = Effect.fn("KnowledgeImportStore.approved")(function* (
    scope: ImportScope,
    before = Number.MAX_SAFE_INTEGER,
  ) {
    const { project, origin } = yield* keys(scope);
    return yield* sql<{
      readonly sequence: number;
      readonly fingerprint: string;
      readonly edit: string;
    }>`SELECT d.sequence,d.fingerprint,d.edit FROM knowledge_import_decisions d
       JOIN knowledge_import_evidence e ON e.id=d.evidence_id
       WHERE d.project=${project} AND e.project=${project} AND e.origin=${origin}
       AND d.action='accept' AND d.sequence<${before} AND NOT EXISTS (
         SELECT 1 FROM knowledge_import_decisions n JOIN knowledge_import_evidence m ON m.id=n.evidence_id
         WHERE n.project=d.project AND n.fingerprint=d.fingerprint AND m.origin=e.origin AND n.sequence>d.sequence
       ) ORDER BY d.sequence DESC LIMIT 100`;
  }, Effect.mapError(failure));
  const skipped = Effect.fn("KnowledgeImportStore.skipped")(function* (
    scope: ImportScope,
    generation: number,
    after = 0,
  ) {
    const { project, origin } = yield* keys(scope);
    return yield* sql<
      SkippedItem & { readonly id: number; readonly skippedAt: number }
    >`SELECT id,reference,limit_kind AS "limit",skipped_at AS skippedAt FROM knowledge_import_skips
       WHERE project=${project} AND origin=${origin} AND generation=${generation} AND id>${after}
       ORDER BY id LIMIT 100`;
  }, Effect.mapError(failure));
  return { progress, advance, revoke, pending, decide, history, approved, skipped };
});
