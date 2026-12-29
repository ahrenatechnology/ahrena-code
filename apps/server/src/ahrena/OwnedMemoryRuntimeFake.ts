import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Memory from "./OwnedMemory.ts";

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

const homes = new Map<string, Map<string, Scope>>();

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

const call = Effect.fnUntraced(function* (store: Map<string, Scope>, name: string, args: Args) {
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
      const store = homes.get(directory) ?? new Map<string, Scope>();
      homes.set(directory, store);
      Deferred.doneUnsafe(
        ready,
        Effect.succeed({
          instanceId: SecureRandom.uuidV4Unsafe(),
          callTool: (name, args) =>
            Effect.suspend(() =>
              Deferred.isDoneUnsafe(exited) ? fail("unavailable") : call(store, name, args),
            ),
        }),
      );
      return { ready, exited, requestStop: () => Deferred.doneUnsafe(exited, Effect.void) };
    },
  });
}

export const layer = Layer.sync(Memory.Runtime, make);
