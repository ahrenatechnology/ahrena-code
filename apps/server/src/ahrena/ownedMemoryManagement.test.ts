import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";

import { ProjectId } from "@t3tools/contracts";
import { manageMemory } from "./ownedMemoryManagement.ts";
import type { Instance } from "./OwnedMemory.ts";

const projectId = ProjectId.make("project");
const scope = { kind: "project", projectId } as const;
const path = "notes/test.md";
const revision = "12345678-1234-4234-8234-123456789012";
function fixture(callTool: Instance["callTool"]) {
  const instance = { instanceId: "fixture", callTool };
  return {
    getInstance: Effect.succeedSome(instance),
    authorize: () => Effect.succeed(true),
    actor: "fixture",
  };
}
function response(value: unknown) {
  return Effect.succeed({ content: [{ type: "text", text: JSON.stringify(value) }] });
}
it.effect("#776/AC-1 distinguishes empty search from provider failure", () =>
  Effect.gen(function* () {
    for (const [result, status] of [
      [response({ hits: [] }), "hits"],
      [Effect.fail("unavailable" as const), "unavailable"],
    ] as const) {
      const service = fixture(() => result);
      expect(
        yield* manageMemory(service, { scope, action: { kind: "search", query: "test" } }),
      ).toMatchObject({ status });
    }
  }),
);
it.effect("#776/AC-2 checks permission again before returning retrieved content", () =>
  Effect.gen(function* () {
    let active = true;
    const service = fixture(() => {
      active = false;
      return response({ hits: [] });
    });
    service.authorize = () => Effect.succeed(active);
    expect(yield* manageMemory(service, { scope, action: { kind: "pages" } })).toEqual({
      status: "denied",
    });
  }),
);
it.effect("#776/AC-3 creates only when absent and deletes only the confirmed revision", () =>
  Effect.gen(function* () {
    const calls: unknown[] = [];
    const service = fixture((name, args) => {
      calls.push([name, args]);
      return response({ path, page_id: revision, deleted: true });
    });
    for (const action of [
      { kind: "create", path, body: "new" },
      { kind: "delete", path, revision, confirmed: true },
    ] as const) {
      yield* manageMemory(service, { scope, action });
    }
    expect(calls).toMatchObject([
      ["memory_write_page", { path, create_only: true }],
      ["memory_delete_page", { path, expected_page_id: revision }],
    ]);
  }),
);
it.effect("#776/AC-1 only exposes direct links in the resolved scope", () =>
  Effect.gen(function* () {
    const service = fixture((_name, args) => {
      const edge = {
        workspace: args.workspace,
        project: args.project,
        path: "notes/other.md",
        depth: 1,
        direction: "link",
      };
      return response({
        path,
        page_id: revision,
        related: [edge, { ...edge, project: "elsewhere" }, { ...edge, path: "private/other.md" }],
      });
    });
    expect(yield* manageMemory(service, { scope, action: { kind: "relations", path } })).toEqual({
      status: "relations",
      path,
      edges: [{ path: "notes/other.md", direction: "link" }],
      truncated: false,
    });
  }),
);
it.effect("#776/AC-2 rejects unbound identities and private paths before retrieval", () =>
  Effect.gen(function* () {
    const service = fixture(() => Effect.die("unexpected access"));
    for (const target of [
      { kind: "personal" },
      { kind: "agent", agentId: "agent" },
      scope,
    ] as const) {
      expect(
        yield* manageMemory(service, {
          scope: target,
          action: { kind: "page", path: "private/page.md" },
        }),
      ).toEqual({ status: "denied" });
    }
  }),
);
it.effect(
  "#776/AC-3 previews Markdown without writing, binds confirmation to content and handles races",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const service = fixture((name) => {
        calls.push(name);
        return Effect.fail(
          name === "memory_read_page"
            ? ("page_not_found" as const)
            : ("precondition_failed" as const),
        );
      });
      const body = "# Example";
      const preview = yield* manageMemory(service, { scope, action: { kind: "preview", body } });
      if (preview.status !== "preview") throw new Error("expected preview");
      expect(preview.duplicate).toBe(false);
      const action = { kind: "import", body, confirmed: true, digest: preview.digest } as const;
      expect(
        yield* manageMemory(service, { scope, action: { ...action, body: "changed" } }),
      ).toEqual({ status: "conflict" });
      expect(yield* manageMemory(service, { scope, action })).toEqual({ status: "duplicate" });
      expect(calls).toEqual(["memory_read_page", "memory_write_page"]);
    }),
);
it.effect("#776/AC-3 keeps the original author and origin on conditional edits", () =>
  Effect.gen(function* () {
    const author = "author-" + "a".repeat(64);
    const tags = [author, "origin-manual", "editor-" + "b".repeat(64)];
    const calls: unknown[] = [];
    const service = fixture((name, args) => {
      calls.push(args);
      return name === "memory_read_page"
        ? response({
            path,
            page_id: revision,
            title: "Test",
            body: "old",
            truncated: false,
            frontmatter: { tags },
          })
        : response({ path, page_id: "12345678-1234-4234-8234-123456789013" });
    });
    expect(
      yield* manageMemory(service, {
        scope,
        action: { kind: "edit", revision, path, body: "new" },
      }),
    ).toMatchObject({ status: "saved" });
    expect(calls[1]).toMatchObject({
      expected_page_id: revision,
      tags: [author, "origin-manual", expect.stringMatching(/^editor-[a-f0-9]{64}$/)],
    });
  }),
);
