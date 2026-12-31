import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { make } from "./OwnedMemoryRuntimeFake.ts";
import { memoryLayerScope } from "./ownedMemoryScope.ts";

const global = memoryLayerScope("global", "project-1");
const project = memoryLayerScope("project", "project-1");

const open = Effect.fn(function* (directory: string) {
  const handle = make().start({
    directory,
    host: "127.0.0.1",
    token: Redacted.make("fixture"),
    inheritEnvironment: false,
  });
  const instance = yield* Deferred.await(handle.ready);
  const call = Effect.fn(function* (name: string, args: Readonly<Record<string, unknown>>) {
    const value = yield* instance.callTool(name, args);
    const { content } = value as { content: [{ type: "text"; text: string }] };
    return JSON.parse(content[0].text) as Record<string, unknown>;
  });
  return { handle, call, instance };
});

it.effect("#1080/AC-1 a page is created, found in its layer only, and reopened", () =>
  Effect.gen(function* () {
    const { call } = yield* open("/fixture/ac-1");
    const page = { path: "notes/cart.md", body: "# Keep the cart\n\nA failed checkout." };
    const saved = yield* call("memory_write_page", { ...global, ...page, create_only: true });
    expect(saved).toMatchObject({ path: page.path, page_id: expect.any(String) });

    const query = { global: false, query: "failed checkout", limit: 20 };
    const hits = yield* call("memory_query", { ...query, scopes: [global] });
    expect(hits).toEqual({
      hits: [
        {
          id: saved.page_id,
          path: page.path,
          title: "Keep the cart",
          superseded: false,
          ...global,
        },
      ],
    });
    const other = yield* Effect.flip(call("memory_query", { ...query, scopes: [project] }));
    expect(other).toBe("query_scope_not_found");

    const read = yield* call("memory_read_page", {
      ...global,
      path: page.path,
      include_related: false,
      max_chars: 64000,
    });
    expect(read).toEqual({
      path: page.path,
      page_id: saved.page_id,
      title: "Keep the cart",
      body: page.body,
      truncated: false,
      frontmatter: { tags: [] },
    });
  }),
);

it.effect("edits keep history, conditions guard writes, and delete removes the page", () =>
  Effect.gen(function* () {
    const { call } = yield* open("/fixture/history");
    const target = { ...project, path: "notes/a.md" };
    const first = yield* call("memory_write_page", {
      ...target,
      body: "# A\n\none",
      create_only: true,
    });
    expect(
      yield* Effect.flip(call("memory_write_page", { ...target, body: "# A", create_only: true })),
    ).toBe("precondition_failed");
    const second = yield* call("memory_write_page", {
      ...target,
      body: "# A\n\ntwo",
      expected_page_id: first.page_id,
    });
    const history = yield* call("memory_query", {
      scopes: [project],
      global: false,
      path_prefix: target.path,
      include_superseded: true,
      query: "A",
      limit: 20,
    });
    expect(history.hits).toEqual([
      expect.objectContaining({ id: second.page_id, superseded: false }),
      expect.objectContaining({ id: first.page_id, superseded: true }),
    ]);
    expect(yield* call("memory_recent", { ...project, limit: 20 })).toMatchObject({
      hits: [{ id: second.page_id, path: target.path }],
    });
    expect(yield* call("memory_briefing", { ...project, recent_pages_limit: 1 })).toEqual({
      scope: project,
      counts: { pages_latest: 1, pages_all: 2, sessions: 0, observations: 0 },
    });
    expect(
      yield* Effect.flip(
        call("memory_delete_page", { ...target, expected_page_id: first.page_id }),
      ),
    ).toBe("precondition_failed");
    expect(
      yield* call("memory_delete_page", { ...target, expected_page_id: second.page_id }),
    ).toEqual({ path: target.path, deleted: true });
    expect(
      yield* Effect.flip(call("memory_read_page", { ...target, include_related: false })),
    ).toBe("page_not_found");
  }),
);

it.effect("pages survive a restart in the same home and stop with the runtime", () =>
  Effect.gen(function* () {
    const first = yield* open("/fixture/restart");
    const target = { ...global, path: "notes/kept.md" };
    yield* first.call("memory_write_page", { ...target, body: "# Kept", create_only: true });
    first.handle.requestStop();
    yield* Deferred.await(first.handle.exited);
    expect(yield* Effect.flip(first.call("memory_recent", { ...global, limit: 20 }))).toBe(
      "unavailable",
    );

    const second = yield* open("/fixture/restart");
    expect(
      yield* second.call("memory_read_page", { ...target, include_related: false }),
    ).toMatchObject({ title: "Kept" });
    const elsewhere = yield* open("/fixture/elsewhere");
    expect(
      yield* Effect.flip(elsewhere.call("memory_read_page", { ...target, include_related: false })),
    ).toBe("page_not_found");
    expect(yield* Effect.flip(second.call("memory_unknown", {}))).toBe("unavailable");
  }),
);

const hookItem = (key: string, at = { workspace: "ahrena", project: "app" }) => ({
  url: `/hook?event=user-prompt-submit&agent=claude-code&workspace=${at.workspace}&project=${at.project}&source_event=user-prompt-submit&ingest_key=${key}`,
  body: { session_id: "native-session-17", cwd: "/work/app", prompt: `Prompt ${key}` },
});

it.effect("#1279/AC-1 stores a hook batch and reads it back for that project only", () =>
  Effect.gen(function* () {
    const { instance, call } = yield* open("/fixture/hooks-stored");
    const outcomes = yield* instance.sendHookBatch([
      hookItem("k1"),
      hookItem("k2"),
      { url: "/hook?event=post-tool-use&workspace=ahrena&project=app", body: { cwd: "/work/app" } },
    ]);
    expect(outcomes).toEqual(["stored", "stored", "dropped_invalid"]);
    const read = yield* call("memory_read_session_observations", {
      workspace: "ahrena",
      project: "app",
      session_id: "native-session-17",
    });
    expect(read).toMatchObject({
      session: { session_id: "native-session-17", cwd: "/work/app", observation_count: 2 },
      total: 2,
    });
    expect(read.observations).toEqual([
      expect.objectContaining({ source_event: "user-prompt-submit", body: "Prompt k1" }),
      expect.objectContaining({ source_event: "user-prompt-submit", body: "Prompt k2" }),
    ]);
    expect(
      yield* Effect.flip(
        call("memory_read_session_observations", {
          workspace: "ahrena",
          project: "other",
          session_id: "native-session-17",
        }),
      ),
    ).toBe("unavailable");
  }),
);

it.effect("#1279/AC-2 answers replayed for every ingest key it already holds", () =>
  Effect.gen(function* () {
    const { instance, handle } = yield* open("/fixture/hooks-replayed");
    const batch = [hookItem("k1"), hookItem("k2")];
    expect(yield* instance.sendHookBatch(batch)).toEqual(["stored", "stored"]);
    expect(yield* instance.sendHookBatch(batch)).toEqual(["replayed", "replayed"]);
    expect(
      yield* instance.sendHookBatch([hookItem("k1", { workspace: "ahrena", project: "other" })]),
    ).toEqual(["stored"]);
    handle.requestStop();
    const reopened = yield* open("/fixture/hooks-replayed");
    expect(yield* reopened.instance.sendHookBatch(batch)).toEqual(["replayed", "replayed"]);
  }),
);

it.effect("#1279/AC-3 refuses an oversized batch and #1279/AC-4 fails once stopped", () =>
  Effect.gen(function* () {
    const { instance, handle } = yield* open("/fixture/hooks-refused");
    const many = Array.from({ length: 257 }, (_, i) => hookItem(`k${i}`));
    expect(yield* Effect.flip(instance.sendHookBatch(many))).toBe("batch_refused");
    handle.requestStop();
    expect(yield* Effect.flip(instance.sendHookBatch([hookItem("k1")]))).toBe("unavailable");
  }),
);
