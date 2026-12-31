import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Memory from "./OwnedMemory.ts";
import { hookBatchBody } from "./OwnedMemoryRuntimeMcp.ts";

// In-process stand-in for the ai-memory tools, selected only by the scenario harness.
// It answers in the pinned runtime's shapes; pages live in this process, one store per home.

type Failure = Effect.Error<ReturnType<Memory.Instance["callTool"]>>;
interface Version {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tags: ReadonlyArray<string>;
}
type Scope = Map<string, Version[]>;
type Args = Readonly<Record<string, unknown>>;

interface Observation {
  readonly id: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly sourceEvent: string | null;
  readonly body: string;
}
interface HookScope {
  readonly keys: Set<string>;
  readonly observations: Observation[];
}
interface Home {
  readonly pages: Map<string, Scope>;
  readonly hooks: Map<string, HookScope>;
}

const homes = new Map<string, Home>();

const text = (value: unknown) =>
  Effect.succeed({ content: [{ type: "text", text: JSON.stringify(value) }] });
const fail = (reason: Failure) => Effect.fail(reason);
const string = (value: unknown) => (typeof value === "string" ? value : "");
const titleOf = (path: string, body: string) =>
  body.match(/^# ([^\n]+)/)?.[1]?.trim() ?? path.replace(/^.*\//, "").replace(/\.md$/, "");

function coordinates(args: Args) {
  const [scope] = Array.isArray(args.scopes) ? args.scopes : [args];
  const record: Args = typeof scope === "object" && scope !== null ? scope : {};
  return { workspace: string(record.workspace), project: string(record.project) };
}

function sendHookBatch(home: Home, items: ReadonlyArray<Memory.HookBatchItem>) {
  return items.map(({ url, body }): Memory.HookOutcome => {
    const query = new URL(url, "http://fake.invalid").searchParams;
    const sessionId = string(body.session_id);
    if (!sessionId.trim()) return "dropped_invalid";
    const key = `${query.get("workspace") ?? ""}/${query.get("project") ?? ""}`;
    const scope = home.hooks.get(key) ?? { keys: new Set<string>(), observations: [] };
    home.hooks.set(key, scope);
    const ingestKey = query.get("ingest_key");
    const keyed = ingestKey !== null && /^[A-Za-z0-9_-]{1,64}$/.test(ingestKey);
    if (keyed && scope.keys.has(ingestKey)) return "replayed";
    if (keyed) scope.keys.add(ingestKey);
    const { session_id: _session, cwd, ...data } = body;
    scope.observations.push({
      id: SecureRandom.uuidV4Unsafe(),
      sessionId,
      cwd: string(cwd),
      sourceEvent: query.get("source_event"),
      body: typeof data.prompt === "string" ? data.prompt : JSON.stringify(data),
    });
    return "stored";
  });
}

const call = Effect.fnUntraced(function* (home: Home, name: string, args: Args) {
  const store = home.pages;
  const at = coordinates(args);
  const key = `${at.workspace}/${at.project}`;
  const scope = store.get(key);
  const path = string(args.path);
  const versions = scope?.get(path);
  const latest = versions?.at(-1);
  const hit = (version: Version, page: string, superseded: boolean) => ({
    id: version.id,
    path: page,
    title: version.title,
    superseded,
    ...at,
  });
  switch (name) {
    case "memory_write_page": {
      const expected = args.expected_page_id;
      if (
        (args.create_only === true && latest) ||
        (expected !== undefined && latest?.id !== expected)
      )
        return yield* fail("precondition_failed");
      const body = string(args.body);
      const version = {
        id: SecureRandom.uuidV4Unsafe(),
        title: titleOf(path, body),
        body,
        tags: Array.isArray(args.tags) ? args.tags.map(string) : [],
      };
      const target = scope ?? new Map<string, Version[]>();
      store.set(key, target);
      // Re-inserting keeps the map in the order pages were last written.
      target.delete(path);
      target.set(path, [...(versions ?? []), version]);
      return yield* text({ path, page_id: version.id });
    }
    case "memory_read_page":
      if (!latest) return yield* fail("page_not_found");
      return yield* text({
        path,
        page_id: latest.id,
        title: latest.title,
        body: latest.body,
        truncated: false,
        frontmatter: { tags: latest.tags },
        ...(args.include_related === true ? { related: [] } : {}),
      });
    case "memory_delete_page":
      if (!latest) return yield* fail("page_not_found");
      if (latest.id !== args.expected_page_id) return yield* fail("precondition_failed");
      scope?.delete(path);
      return yield* text({ path, deleted: true });
    case "memory_query": {
      if (!scope) return yield* fail("query_scope_not_found");
      const terms = string(args.query).toLowerCase().split(/\s+/).filter(Boolean);
      const prefix = string(args.path_prefix);
      const hits = Array.from(scope)
        .reverse()
        .filter(([page]) => page.startsWith(prefix))
        .flatMap(([page, all]) =>
          (args.include_superseded === true ? all : all.slice(-1))
            .map((version) => ({ page, version, superseded: version !== all.at(-1) }))
            .reverse(),
        )
        .filter(({ version }) =>
          terms.every((term) => `${version.title}\n${version.body}`.toLowerCase().includes(term)),
        );
      return yield* text({
        hits: hits
          .slice(0, Number(args.limit) || 20)
          .map(({ page, version, superseded }) => hit(version, page, superseded)),
      });
    }
    case "memory_recent":
      if (!scope) return yield* fail("query_scope_not_found");
      return yield* text({
        hits: Array.from(scope)
          .reverse()
          .slice(0, Number(args.limit) || 20)
          .flatMap(([page, all]) => {
            const last = all.at(-1);
            return last ? [hit(last, page, false)] : [];
          }),
      });
    case "memory_briefing": {
      if (!scope) return yield* fail("query_scope_not_found");
      const pages = Array.from(scope.values());
      return yield* text({
        scope: at,
        counts: {
          pages_latest: pages.length,
          pages_all: pages.reduce((sum, all) => sum + all.length, 0),
          sessions: 0,
          observations: 0,
        },
      });
    }
    case "memory_read_session_observations": {
      const observations = (home.hooks.get(key)?.observations ?? []).filter(
        (observation) => observation.sessionId === string(args.session_id),
      );
      const first = observations[0];
      if (!first) return yield* fail("unavailable");
      return yield* text({
        session: {
          session_id: first.sessionId,
          cwd: first.cwd,
          observation_count: observations.length,
        },
        observations: observations.map((observation) => ({
          id: observation.id,
          session_id: observation.sessionId,
          body: observation.body,
          source_event: observation.sourceEvent,
        })),
        total: observations.length,
      });
    }
    case "memory_forget_sweep":
      return yield* text({
        dry_run: args.dry_run === true,
        candidates_evaluated: 0,
        observations_prunable: 0,
        observations_pruned: 0,
        hard_deleted: 0,
      });
    default:
      return yield* fail("unavailable");
  }
});

export function make(): Memory.Runtime["Service"] {
  return Memory.Runtime.of({
    start: ({ directory }) => {
      const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
      const exited = Deferred.makeUnsafe<void>();
      const home = homes.get(directory) ?? { pages: new Map<string, Scope>(), hooks: new Map() };
      homes.set(directory, home);
      Deferred.doneUnsafe(
        ready,
        Effect.succeed({
          instanceId: SecureRandom.uuidV4Unsafe(),
          callTool: (name, args) =>
            Effect.suspend(() =>
              Deferred.isDoneUnsafe(exited) ? fail("unavailable") : call(home, name, args),
            ),
          sendHookBatch: (items) =>
            Effect.suspend(() => {
              if (hookBatchBody(items) === undefined) return Effect.fail("batch_refused" as const);
              if (Deferred.isDoneUnsafe(exited)) return Effect.fail("unavailable" as const);
              return Effect.succeed(sendHookBatch(home, items));
            }),
        }),
      );
      return { ready, exited, requestStop: () => Deferred.doneUnsafe(exited, Effect.void) };
    },
  });
}

export const layer = Layer.sync(Memory.Runtime, make);
