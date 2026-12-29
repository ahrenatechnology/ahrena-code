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
