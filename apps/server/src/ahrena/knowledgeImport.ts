import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { knowledgeSourceNames, type KnowledgeAction } from "@t3tools/contracts";
import type { make, ImportScope } from "../persistence/KnowledgeImportStore.ts";
import { digest, extract, safeClaim, type Document } from "./knowledgeEvidence.ts";

export type Selection = KnowledgeAction["selection"];
type Command = KnowledgeAction["command"];
// An offset counts documents from 0; any other cursor is a token only its source reads.
export type Cursor = number | string;
export interface Page {
  readonly documents: readonly Document[];
  readonly complete: boolean;
  readonly next?: Cursor;
  readonly consumed?: number;
  readonly skipped?: ReadonlyArray<{ readonly reference: string; readonly limit: "permission" }>;
}
export interface Limited {
  readonly limit: "rate_limit" | "quota";
  readonly until: number;
}
export interface SourceLimits {
  readonly pageSize: number;
  readonly readsPerRun: number | null;
}
export interface Source {
  readonly identity: string;
  readonly account: string | null;
  readonly directory: string | null;
  readonly limits?: SourceLimits;
  read(cursor: Cursor): Effect.Effect<Page, "unavailable" | Limited>;
}
interface Dependencies {
  readonly access?: {
    readonly forSource: (source: Selection["source"]) => SourceDependencies;
    readonly allowedFor: (source: Selection["source"]) => Effect.Effect<boolean>;
  };
  readonly store: Effect.Success<typeof make>;
  readonly environmentId: string;
  readonly projectId: string;
  readonly actor: string;
  readonly allowed: Effect.Effect<boolean>;
  readonly resolve: Effect.Effect<Source | undefined, "unavailable" | "not_connected">;
  readonly launch: (job: Effect.Effect<void>) => Effect.Effect<void>;
}
type SourceDependencies = Omit<Dependencies, "actor" | "allowed" | "access">;
const denied = Effect.fail("denied" as const);
// A source that lost its connection mid-job stops like one whose access was withdrawn.
const connected = (deps: Pick<Dependencies, "resolve">) =>
  deps.resolve.pipe(
    Effect.catchIf(
      (error) => error === "not_connected",
      () => denied,
    ),
  );
const unmetered: SourceLimits = { pageSize: 100, readsPerRun: null };
const isLimited = (error: "unavailable" | Limited) => typeof error === "object";
const storedCursor = Schema.fromJsonString(
  Schema.Union([Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), Schema.String]),
);
const encodeCursor = Schema.encodeSync(storedCursor);
const decodeCursor = (stored: string) =>
  stored === ""
    ? Effect.succeed(0)
    : Schema.decodeEffect(storedCursor)(stored).pipe(Effect.mapError(() => "invalid" as const));
const position = ({ cursor, batch }: { readonly cursor: string; readonly batch: number }) => {
  const decoded = cursor === "" ? Option.some(0) : Schema.decodeOption(storedCursor)(cursor);
  return Option.isSome(decoded) && typeof decoded.value === "number" ? decoded.value : batch;
};
const resumeTime = (resumeAt: number | null) => (resumeAt === null ? {} : { resumeAt });
// oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Ephemeral process nonce invalidates previews on restart.
const salt = crypto.randomUUID();
export const originOf = (source: Source) =>
  digest(source.identity, source.account, source.directory);
const selectionKey = (scope: ImportScope, selection: Selection) =>
  digest(
    scope,
    selection.from,
    selection.to,
    selection.categories,
    selection.provider,
    selection.destination,
  );
export const knowledgeSources = Effect.fn("KnowledgeImport.sources")(function* (
  dependencies: (source: Selection["source"]) => SourceDependencies,
  allowed: (source: Selection["source"]) => Dependencies["allowed"],
  expected?: ImportScope,
) {
  const sources = [];
  for (const source of knowledgeSourceNames) {
    if (!(yield* allowed(source))) continue;
    const { environmentId, projectId, store, resolve } = dependencies(source);
    if (expected && (environmentId !== expected.environmentId || projectId !== expected.projectId))
      continue;
    const current = yield* resolve.pipe(Effect.orElseSucceed(() => undefined));
    if (!current || !(yield* allowed(source))) continue;
    const scope = { environmentId, projectId, source, origin: originOf(current) };
    if (expected?.source === source && scope.origin !== expected.origin) continue;
    const state = yield* store.progress(scope);
    if (!state || state.status === "revoked") continue;
    const selection: Selection = {
      source,
      ...state.filters,
      provider: "local",
      destination: "project",
    };
    if (state.selection !== selectionKey(scope, selection)) continue;
    sources.push({
      selection,
      grantId: state.grantId,
      generation: state.generation,
      phase: state.status,
      cursor: position(state),
      ...resumeTime(state.resumeAt),
      batch: state.batch,
    });
  }
  const visible = yield* Effect.filter(sources, ({ selection }) => allowed(selection.source));
  return { status: "knowledgeSources", sources: visible } as const;
});
const currentSource = Effect.fn("KnowledgeImport.currentSource")(function* (
  deps: Dependencies,
  scope: ImportScope,
  generation: number,
) {
  if (!(yield* deps.allowed)) return yield* denied;
  const source = yield* connected(deps);
  const state = yield* deps.store.progress(scope);
  if (
    !source ||
    originOf(source) !== scope.origin ||
    state?.generation !== generation ||
    state.status === "revoked" ||
    !(yield* deps.allowed)
  )
    return yield* denied;
  return source;
});
const reviewGrants = Effect.fn("KnowledgeImport.reviewGrants")(function* (
  deps: Dependencies,
  scope: ImportScope,
  generation: number,
) {
  const { sources } = yield* knowledgeSources(
    deps.access?.forSource ?? (() => deps),
    deps.access?.allowedFor ??
      ((source) => (source === scope.source ? deps.allowed : Effect.succeed(false))),
    scope,
  );
  if (
    !sources.some(
      (entry) => entry.selection.source === scope.source && entry.generation === generation,
    )
  )
    return yield* denied;
  yield* currentSource(deps, scope, generation);
  return sources.map(({ grantId }) => grantId);
});
const proposals = Effect.fn("KnowledgeImport.proposals")(function* (
  deps: Dependencies,
  scope: ImportScope,
  selection: Selection,
  generation: number,
  afterId: number,
  id?: number,
) {
  const pending = yield* deps.store.pending(
    scope,
    afterId,
    yield* reviewGrants(deps, scope, generation),
  );
  const result = [];
  let cursor: string | undefined;
  let items: ReturnType<typeof extract> = [];
  for (const row of pending) {
    if (row.generation !== generation || (id !== undefined && row.id !== id)) continue;
    if (cursor !== row.startCursor) {
      cursor = row.startCursor;
      const source = yield* currentSource(deps, scope, generation);
      const batch = yield* source
        .read(yield* decodeCursor(cursor))
        .pipe(Effect.mapError((error) => (isLimited(error) ? "unavailable" : error)));
      items = batch.documents
        .filter((d) => d.occurredAt >= selection.from && d.occurredAt <= selection.to)
        .flatMap((doc) => extract(doc, selection.categories, scope.source));
    }
    const item = items.find(
      (i) =>
        i.reference === row.reference &&
        i.fingerprint === row.fingerprint &&
        i.exactFingerprint === row.exactFingerprint &&
        i.author === row.author &&
        i.occurredAt === row.occurredAt &&
        i.category === row.category &&
        i.relation === row.relation,
    );
    if (item) result.push({ ...item, id: row.id });
  }
  yield* currentSource(deps, scope, generation);
  const last = pending.at(-1);
  return { pending: result, ...(pending.length === 100 && last ? { nextAfterId: last.id } : {}) };
});
const worker = Effect.fn("KnowledgeImport.worker")(function* (
  deps: Dependencies,
  scope: ImportScope,
  selection: Selection,
  revision: number,
) {
  const { store } = deps;
  let expected = revision;
  let stage = "progress";
  const jobId = digest(salt, scope, revision);
  const report = (step: string, cause: Cause.Cause<unknown>) => {
    const error = Option.getOrUndefined(Cause.findErrorOption(cause));
    const category = Cause.hasInterrupts(cause)
      ? "interrupted"
      : error === "denied" ||
          error === "storage" ||
          error === "invalid" ||
          error === "stale" ||
          error === "unavailable"
        ? error
        : "unexpected";
    return Effect.logWarning("Knowledge import interrupted", {
      stage: step,
      jobId,
      revision: expected,
      category,
    });
  };
  let reader: Source | undefined;
  let reads = 0;
  const run = Effect.gen(function* () {
    while (true) {
      stage = "progress";
      const state = yield* store.progress(scope);
      if (!state || state.revision !== expected || state.status !== "running") return;
      stage = "authorize";
      const source = yield* currentSource(deps, scope, state.generation);
      if (scope.source === "ahrena") reader ??= source;
      const { pageSize, readsPerRun } = (reader ?? source).limits ?? unmetered;
      stage = "checkpoint";
      if (readsPerRun !== null && reads >= readsPerRun) {
        yield* store.advance(scope, expected, {
          kind: "pause",
          until: yield* Clock.currentTimeMillis,
          skipped: [{ reference: digest(state.cursor), limit: "run_budget" }],
        });
        return;
      }
      stage = "read";
      const cursor = yield* decodeCursor(state.cursor);
      reads++;
      const outcome = yield* (reader ?? source).read(cursor).pipe(
        Effect.map((page) => ({ page })),
        Effect.catchIf(isLimited, (limited) => Effect.succeed({ limited })),
      );
      if ("limited" in outcome) {
        stage = "pause";
        const paused = yield* store.advance(scope, expected, {
          kind: "pause",
          until: outcome.limited.until,
        });
        const wait = outcome.limited.until - (yield* Clock.currentTimeMillis);
        yield* Effect.sleep(Duration.millis(Math.max(0, wait)));
        stage = "resume";
        const latest = yield* store.progress(scope);
        if (latest?.revision !== paused.revision || latest.status !== "paused") return;
        expected = (yield* store.advance(scope, paused.revision, { kind: "resume" })).revision;
        continue;
      }
      const batch = outcome.page;
      const following =
        batch.next ??
        (typeof cursor === "number"
          ? cursor + (batch.consumed ?? batch.documents.length)
          : undefined);
      if (
        batch.documents.length > Math.min(pageSize, 100) ||
        (!batch.complete && (following === undefined || following === cursor))
      )
        return yield* denied;
      stage = "extract";
      const items = batch.documents
        .filter((d) => d.occurredAt >= selection.from && d.occurredAt <= selection.to)
        .flatMap((doc) => extract(doc, selection.categories, selection.source));
      if (items.length > 100 || !(yield* deps.allowed)) return yield* denied;
      const current = yield* connected(deps);
      if (!current || originOf(current) !== scope.origin) return yield* denied;
      stage = "checkpoint";
      const next = yield* store.advance(scope, expected, {
        kind: "batch",
        cursor: encodeCursor(following ?? cursor),
        items: items.map(({ summary: _summary, ...metadata }) => metadata),
        complete: batch.complete,
        skipped: (batch.skipped ?? []).map(({ reference, limit }) => ({
          reference: digest(reference),
          limit,
        })),
      });
      if (batch.complete) return;
      expected = next.revision;
      yield* Effect.yieldNow;
    }
  });
  yield* run.pipe(
    Effect.onError((cause) =>
      Effect.gen(function* () {
        yield* report(stage, cause);
        yield* store
          .advance(scope, expected, { kind: "fail" })
          .pipe(Effect.catchCause((error) => report("recordFailure", error)));
      }),
    ),
    Effect.ignoreCause,
  );
});
export const knowledge = Effect.fn("KnowledgeImport.manage")(function* (
  deps: Dependencies,
  selection: Selection,
  command: Command,
) {
  const { store, environmentId, projectId, actor } = deps;
  if (!(yield* deps.allowed) || selection.from > selection.to || !selection.categories.length)
    return yield* denied;
  const source = yield* deps.resolve.pipe(
    Effect.catchIf(
      (error) => error === "not_connected",
      () => Effect.succeed("not_connected" as const),
    ),
  );
  if (source === "not_connected") return { status: "notConnected" } as const;
  if (!source) return { status: "unsupported" } as const;
  const scope = { environmentId, projectId, source: selection.source, origin: originOf(source) };
  const external = selection.source === "claude" || selection.source === "codex";
  if (external && (!source.account || !source.directory)) return yield* denied;
  let state = yield* store.progress(scope);
  const key = selectionKey(scope, selection);
  const challenge = digest(salt, key, actor, state?.revision ?? 0);
  if (command.kind === "preview")
    return {
      status: "knowledgePreview",
      digest: challenge,
      account: source.account,
      directory: source.directory,
    } as const;
  if (command.kind === "start") {
    if (
      command.digest !== challenge ||
      command.confirmed !== true ||
      (external &&
        (command.activate !== true ||
          command.account !== source.account ||
          command.directory !== source.directory))
    )
      return yield* denied;
    state = yield* store.advance(scope, state?.revision ?? 0, {
      kind: "authorize",
      verified: true,
      selection: key,
      filters: { from: selection.from, to: selection.to, categories: selection.categories },
    });
    yield* deps.launch(worker(deps, scope, selection, state.revision));
  } else {
    if (!state) return { status: "missing" } as const;
    if (command.kind === "revoke") state = yield* store.revoke(scope, command.grantId);
    else if (state.selection !== key || state.status === "revoked") return yield* denied;
    else if (command.kind === "cancel")
      state = yield* store.advance(scope, state.revision, { kind: "cancel" });
    else if (command.kind === "resume") {
      if (state.status === "running")
        state = yield* store.advance(scope, state.revision, { kind: "cancel" });
      state = yield* store.advance(scope, state.revision, { kind: "resume" });
      yield* deps.launch(worker(deps, scope, selection, state.revision));
    } else if (command.kind === "review") {
      const {
        pending: [item],
      } = yield* proposals(deps, scope, selection, state.generation, command.id - 1, command.id);
      if (!item) return yield* denied;
      const edit = command.edit ?? item.summary;
      if (command.decision === "accept" && !safeClaim(edit)) return yield* denied;
      yield* store.decide(
        scope,
        item.id,
        command.decision === "accept"
          ? {
              action: "accept",
              edit,
              actor: digest(actor),
              exactFingerprint: item.exactFingerprint,
            }
          : { action: "reject", actor: digest(actor) },
        yield* reviewGrants(deps, scope, state.generation),
      );
    }
  }
  const skipped = state.status === "revoked" ? [] : yield* store.skipped(scope, state.generation);
  const page =
    state.status === "revoked"
      ? { pending: [] }
      : yield* proposals(
          deps,
          scope,
          selection,
          state.generation,
          command.kind === "status" ? (command.afterId ?? 0) : 0,
        );
  if (!(yield* deps.allowed)) return yield* denied;
  return {
    status: "knowledgeProgress",
    grantId: state.grantId,
    generation: state.generation,
    phase: state.status,
    cursor: position(state),
    ...resumeTime(state.resumeAt),
    batch: state.batch,
    skipped: skipped.map(({ reference, limit, skippedAt }) => ({ reference, limit, skippedAt })),
    ...page,
    pending: page.pending.map(({ exactFingerprint: _exactFingerprint, ...item }) => item),
  } as const;
});

// A grant that was authorized and not revoked is the person's confirmation of this exact source.
export const grantStatus = Effect.fn("KnowledgeImport.grantStatus")(function* (
  store: Pick<Dependencies["store"], "progress">,
  environmentId: string,
  projectId: string,
  source: Selection["source"],
  current: Source,
) {
  const state = yield* store.progress({
    environmentId,
    projectId,
    source,
    origin: originOf(current),
  });
  if (state) return state.status === "revoked" ? ("revoked" as const) : ("active" as const);
});

// Read the human decision at query time. A revoke stops reads, not what the person accepted.
export const approved = Effect.fn("KnowledgeImport.approved")(function* (
  store: Dependencies["store"],
  environmentId: string,
  projectId: string,
  source: Selection["source"],
  resolve: Dependencies["resolve"],
  query: string,
) {
  const current = yield* resolve;
  if (!current) return [];
  const scope = { environmentId, projectId, source, origin: originOf(current) };
  const state = yield* store.progress(scope);
  if (!state) return [];
  const terms = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term.length > 2)
    .slice(0, 20);
  const hits: { path: string; text: string }[] = [];
  let before = Number.MAX_SAFE_INTEGER;
  while (terms.length && hits.length < 3) {
    const rows = yield* store.approved(scope, before);
    for (const row of rows) {
      const text = row.edit;
      if (safeClaim(text) && terms.some((term) => text.toLowerCase().includes(term))) {
        hits.push({ path: "imports/knowledge/" + row.fingerprint + ".md", text });
        if (hits.length === 3) break;
      }
    }
    const last = rows.at(-1);
    if (rows.length < 100 || !last || last.sequence >= before) break;
    before = last.sequence;
  }
  if (!hits.length) return [];
  const latest = yield* resolve;
  if (
    !latest ||
    originOf(latest) !== scope.origin ||
    (yield* store.progress(scope))?.revision !== state.revision
  )
    return [];
  return hits;
});
