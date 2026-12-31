import * as Sqlite from "../persistence/Sqlite.ts";
import * as Store from "../persistence/KnowledgeImportStore.ts";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";

import { ProjectId, type KnowledgeAction } from "@t3tools/contracts";
import { manageMemory } from "./ownedMemoryManagement.ts";
import { memoryLayerScope, ownedMemoryScope } from "./ownedMemoryScope.ts";
import type { Instance } from "./OwnedMemory.ts";

const projectId = ProjectId.make("project");
const scope = { kind: "project", projectId } as const;
const path = "notes/test.md";
const revision = "12345678-1234-4234-8234-123456789012";
function fixture(callTool: Instance["callTool"]) {
  const instance = {
    instanceId: "fixture",
    callTool,
    sendHookBatch: () => Effect.fail("unavailable" as const),
  };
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
      { kind: "delete", path, revision, confirmed: true, layer: "global" },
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
      layer: "project",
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

it.effect("#776/AC-3 keeps proposals isolated and only accepts their exact revision once", () =>
  Effect.gen(function* () {
    const writes: unknown[] = [];
    const service = fixture((name, args) => {
      writes.push([name, args]);
      return response({ path, page_id: revision });
    });
    const proposal = yield* manageMemory(service, {
      scope,
      action: { kind: "propose", path, body: "original" },
    });
    if (proposal.status !== "proposed") throw new Error("missing proposal");
    const action = { kind: "review", revision: proposal.revision, decision: "accept" } as const;
    expect(
      yield* manageMemory(service, {
        scope: { kind: "project", projectId: ProjectId.make("other") },
        action,
      }),
    ).toMatchObject({ status: "missing" });
    expect(yield* manageMemory(service, { scope, action: { kind: "suggestions" } })).toMatchObject({
      status: "suggestions",
      proposals: [{ path, body: "original" }],
    });
    expect(writes).toEqual([]);
    expect(yield* manageMemory({ ...service, actor: "reviewer" }, { scope, action })).toMatchObject(
      { status: "saved" },
    );
    expect(yield* manageMemory(service, { scope, action })).toMatchObject({ status: "missing" });
    expect(writes).toMatchObject([
      [
        "memory_write_page",
        {
          path,
          body: "original",
          create_only: true,
          tags: expect.arrayContaining(["origin-proposal"]),
        },
      ],
    ]);
  }),
);
it.effect("#776/AC-1 returns only exact page revisions from project history matches", () =>
  Effect.gen(function* () {
    const service = fixture((_name, args) => {
      expect(args).toMatchObject({ include_superseded: true, global: false, path_prefix: path });
      const hit = { path, id: revision, title: "test", superseded: true };
      return response({
        hits: [
          hit,
          { ...hit, path: path + ".md" },
          { ...hit, workspace: "other", project: "elsewhere" },
        ],
      });
    });
    expect(
      yield* manageMemory(service, {
        scope,
        action: { kind: "history", path, query: "hello", layer: "project" },
      }),
    ).toEqual({
      status: "history",
      coverage: "matches",
      path,
      layer: "project",
      versions: [{ revision, title: "test", superseded: true }],
    });
  }),
);

it.effect(
  "#776/AC-3 keeps failed proposals pending, rejects without writing and expires on replacement",
  () =>
    Effect.gen(function* () {
      let attempts = 0;
      const service = fixture(() => {
        attempts++;
        return Effect.fail("precondition_failed" as const);
      });
      const proposal = yield* manageMemory(service, {
        scope,
        action: { kind: "propose", path, body: "candidate" },
      });
      if (proposal.status !== "proposed") throw new Error("missing proposal");
      const action = { kind: "review", revision: proposal.revision, decision: "accept" } as const;
      const replacement = fixture(() => Effect.die("unexpected write"));
      expect(yield* manageMemory(replacement, { scope, action })).toEqual({ status: "missing" });
      expect(yield* manageMemory(service, { scope, action })).toEqual({ status: "conflict" });
      expect(
        yield* manageMemory(service, { scope, action: { ...action, decision: "reject" } }),
      ).toMatchObject({ status: "rejected" });
      expect(
        yield* manageMemory(service, { scope, action: { kind: "suggestions" } }),
      ).toMatchObject({ proposals: [] });
      expect(attempts).toBe(1);
    }),
);

it.effect("#795/AC-2 scopes manual maintenance and returns only sweep counts", () =>
  Effect.gen(function* () {
    const service = fixture((name, args) => {
      expect(name).toBe("memory_forget_sweep");
      expect(args).toMatchObject({
        dry_run: true,
        project: expect.any(String),
        workspace: expect.any(String),
      });
      return response({
        dry_run: true,
        candidates_evaluated: 5,
        observations_prunable: 3,
        observations_pruned: 0,
        hard_deleted: 0,
        expired: ["private"],
      });
    });
    expect(
      yield* manageMemory(service, { scope, action: { kind: "maintenance", dryRun: true } }),
    ).toEqual({
      status: "maintenance",
      dryRun: true,
      candidates: 5,
      observationsPrunable: 3,
      observationsPruned: 0,
      hardDeleted: 0,
    });
  }),
);

it.effect("#780/AC-1 shows a new project as empty without seeding memory", () =>
  Effect.gen(function* () {
    const service = fixture((name, args) => {
      expect(["memory_briefing", "memory_recent"]).toContain(name);
      expect([ownedMemoryScope(projectId), memoryLayerScope("global", projectId)]).toContainEqual({
        workspace: args.workspace,
        project: args.project,
      });
      return Effect.fail("query_scope_not_found");
    });
    for (const kind of ["overview", "pages"] as const) {
      const request = { scope, action: { kind } };
      expect(yield* manageMemory(service, request)).toEqual(
        kind === "overview"
          ? { status: "overview", pages: 0, versions: 0, sessions: 0, observations: 0 }
          : { status: "hits", hits: [] },
      );
      expect(
        yield* manageMemory(
          fixture(() => Effect.fail("unavailable")),
          request,
        ),
      ).toMatchObject({ status: "unavailable" });
    }
  }),
);
it.effect(
  "#786/AC-1 #786/AC-5 #697/AC-9 another session recovers only active project grants without reading documents",
  () =>
    Effect.gen(function* () {
      const store = yield* Store.make;
      let reads = 0;
      let environmentId = "env";
      let available = false;
      const resolved: string[] = [];
      const service = {
        ...fixture(() => Effect.die("unexpected tool")),
        knowledge: (projectId: ProjectId, source: string) => ({
          projectId,
          environmentId,
          store,
          launch: (job: Effect.Effect<void>) => job,
          resolve: Effect.sync(() => {
            resolved.push(source);
            return source === "git"
              ? {
                  identity: "repo",
                  account: null,
                  directory: null,
                  read: () =>
                    Effect.suspend(() => {
                      reads++;
                      return available
                        ? Effect.succeed({ documents: [], complete: true })
                        : Effect.fail("unavailable" as const);
                    }),
                }
              : undefined;
          }),
        }),
      };
      const selection = {
        source: "git",
        from: 5,
        to: 20,
        categories: ["lesson", "decision"],
        provider: "local",
        destination: "project",
      } as const;
      const list = (id = projectId) =>
        manageMemory(
          { ...service, actor: "another" },
          { scope: { ...scope, projectId: id }, action: { kind: "knowledgeSources" } },
        );
      const empty = { status: "knowledgeSources", sources: [] };
      expect(yield* list()).toEqual(empty);
      const action = { kind: "knowledge", selection } as const;
      const preview = yield* manageMemory(service, {
        scope,
        action: { ...action, command: { kind: "preview" } },
      });
      if (preview.status !== "knowledgePreview") return expect.fail();
      expect(reads).toBe(0);
      yield* manageMemory(service, {
        scope,
        action: { ...action, command: { kind: "start", digest: preview.digest, confirmed: true } },
      });
      const grants = yield* list();
      if (grants.status !== "knowledgeSources" || !grants.sources[0]) return expect.fail();
      const { grantId } = grants.sources[0];
      expect(grants).toEqual({
        status: "knowledgeSources",
        sources: [{ selection, grantId, generation: 1, phase: "failed", cursor: 0, batch: 0 }],
      });
      const partial = (canRead: (source: string) => boolean) =>
        manageMemory(
          {
            ...service,
            authorize: (_id: ProjectId, source?: string) =>
              Effect.sync(() => !source || source === "ahrena" || canRead(source)),
          },
          { scope, action: { kind: "knowledgeSources" } },
        );
      resolved.length = 0;
      expect(yield* partial(() => false)).toEqual(empty);
      expect(resolved).toEqual(["ahrena"]);
      resolved.length = 0;
      expect(yield* partial((source) => source === "git" || source === "adr")).toEqual(grants);
      expect(resolved).toEqual(["ahrena", "git", "adr"]);
      let permitted = true;
      expect(
        yield* partial((source) => {
          if (source === "adr") permitted = false;
          return permitted && source === "git";
        }),
      ).toEqual(empty);
      expect(yield* list(ProjectId.make("other"))).toEqual(empty);
      environmentId = "other";
      expect(yield* list()).toEqual(empty);
      environmentId = "env";
      expect(reads).toBe(1);
      available = true;
      yield* manageMemory(service, { scope, action: { ...action, command: { kind: "resume" } } });
      expect(yield* list()).toMatchObject({ sources: [{ phase: "complete", generation: 1 }] });
      yield* manageMemory(service, {
        scope,
        action: { ...action, command: { kind: "revoke", grantId } },
      });
      expect(yield* list()).toEqual(empty);
      expect(reads).toBe(2);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
it.effect("#786/ACC-8 only currently authorized sources participate in review and pagination", () =>
  Effect.gen(function* () {
    const store = yield* Store.make;
    let git = true;
    let binding = "repo";
    let gitResolutions = 0;
    let enableGitOnRead = false;
    const service = {
      ...fixture(() => Effect.die("unexpected tool")),
      authorize: (_id: ProjectId, source?: string) =>
        Effect.sync(() => source === "ahrena" || (source === "git" && git)),
      knowledge: (projectId: ProjectId, source: string) => ({
        projectId,
        environmentId: "env",
        store,
        launch: (job: Effect.Effect<void>) => job,
        resolve: Effect.sync(() => {
          if (source === "git") gitResolutions++;
          return {
            identity: source === "git" ? binding : "history",
            account: null,
            directory: null,
            read: (cursor: number) =>
              Effect.sync(() => {
                if (enableGitOnRead) git = true;
                const count = source === "git" ? 3 : 101;
                const documents = Array.from({ length: Math.min(100, count - cursor) }, (_, i) => ({
                  reference: "doc-" + (cursor + i),
                  author: "fixture",
                  occurredAt: 10,
                  text: "Decision: Use queue " + (cursor + i),
                }));
                return { documents, complete: cursor + documents.length === count };
              }),
          };
        }),
      }),
    };
    const run = (source: "git" | "ahrena", command: KnowledgeAction["command"]) =>
      manageMemory(service, {
        scope,
        action: {
          kind: "knowledge",
          selection: {
            source,
            from: 1,
            to: 20,
            categories: ["decision"],
            provider: "local",
            destination: "project",
          },
          command,
        },
      });
    const start = Effect.fn("test.start")(function* (source: "git" | "ahrena") {
      const preview = yield* run(source, { kind: "preview" });
      if (preview.status !== "knowledgePreview") return expect.fail();
      const result = yield* run(source, { kind: "start", confirmed: true, digest: preview.digest });
      if (result.status !== "knowledgeProgress") return expect.fail();
      return result;
    });
    const first = yield* start("git");
    expect(first.pending).toHaveLength(3);
    const both = yield* start("ahrena");
    expect(both.pending).toHaveLength(98);
    expect(both.nextAfterId).toBeUndefined();
    git = false;
    gitResolutions = 0;
    const page = yield* run("ahrena", { kind: "status" });
    if (page.status !== "knowledgeProgress" || !page.nextAfterId) return expect.fail();
    expect(page.pending).toHaveLength(100);
    const next = yield* run("ahrena", { kind: "status", afterId: page.nextAfterId });
    expect(next).toMatchObject({ pending: [{ summary: "Use queue 100" }] });
    const [a, b, c] = page.pending;
    if (!a || !b || !c) return expect.fail();
    expect(yield* run("ahrena", { kind: "review", id: a.id, decision: "accept" })).toMatchObject({
      status: "knowledgeProgress",
    });
    expect(gitResolutions).toBe(0);
    enableGitOnRead = true;
    const blocked = yield* run("ahrena", { kind: "review", id: b.id, decision: "reject" });
    expect(blocked.status).toBe("conflict");
    enableGitOnRead = false;
    binding = "replacement";
    expect(yield* run("ahrena", { kind: "status" })).toMatchObject({
      pending: expect.arrayContaining([b, c]),
    });
    binding = "repo";
    yield* run("git", { kind: "revoke", grantId: first.grantId });
    const rejected = yield* run("ahrena", { kind: "review", id: b.id, decision: "reject" });
    if (rejected.status !== "knowledgeProgress") return expect.fail();
    expect(rejected.pending).toHaveLength(99);
    expect(rejected.pending[0]).toEqual(c);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

// A small ai-memory stand-in: pages live in a workspace/project scope that the first write creates.
function layeredMemory() {
  const pages = new Map<string, { path: string; page_id: string; body: string; title: string }>();
  const scopes = new Set<string>();
  let next = 0;
  const scopeOf = (args: Readonly<Record<string, unknown>>) => {
    const target = Array.isArray(args.scopes) ? args.scopes[0] : args;
    return `${target.workspace}/${target.project}`;
  };
  const callTool: Instance["callTool"] = (name, args) => {
    const at = scopeOf(args);
    const key = `${at}/${String(args.path)}`;
    const page = pages.get(key);
    if (name === "memory_write_page") {
      if (args.create_only === true ? page : page?.page_id !== args.expected_page_id)
        return Effect.fail("precondition_failed");
      const saved = {
        path: String(args.path),
        page_id: `12345678-1234-4234-8234-${String(++next).padStart(12, "0")}`,
        body: String(args.body),
        title: String(args.body),
      };
      scopes.add(at);
      pages.set(key, saved);
      return response({ path: saved.path, page_id: saved.page_id });
    }
    if (!scopes.has(at))
      return Effect.fail(name === "memory_read_page" ? "page_not_found" : "query_scope_not_found");
    const local = [...pages.entries()]
      .filter(([where]) => where.startsWith(`${at}/`))
      .map(([, value]) => ({ path: value.path, id: value.page_id, title: value.title }));
    switch (name) {
      case "memory_read_page":
        return page
          ? response({ ...page, truncated: false, frontmatter: { tags: [] } })
          : Effect.fail("page_not_found");
      case "memory_query":
        return response({
          hits: local.filter((hit) =>
            pages.get(`${at}/${hit.path}`)?.body.includes(String(args.query)),
          ),
        });
      case "memory_recent":
        return response({ hits: local });
      case "memory_delete_page":
        if (!page || page.page_id !== args.expected_page_id)
          return Effect.fail("precondition_failed");
        pages.delete(key);
        return response({ path: page.path, deleted: true });
      case "memory_briefing":
        return response({
          scope: { workspace: args.workspace, project: args.project },
          counts: {
            pages_latest: local.length,
            pages_all: local.length,
            sessions: 0,
            observations: 0,
          },
        });
      default:
        return Effect.fail("unavailable");
    }
  };
  return { callTool, pages };
}
const projectA = { kind: "project", projectId: ProjectId.make("project-a") } as const;
const projectB = { kind: "project", projectId: ProjectId.make("project-b") } as const;

it.effect("#1032/AC-1 reads a global memory saved from project A in project B", () =>
  Effect.gen(function* () {
    const service = fixture(layeredMemory().callTool);
    const saved = yield* manageMemory(service, {
      scope: projectA,
      action: { kind: "create", path: "notes/shared.md", body: "Use pnpm everywhere" },
    });
    expect(saved).toMatchObject({ status: "saved", layer: "global" });
    expect(
      yield* manageMemory(service, { scope: projectB, action: { kind: "search", query: "pnpm" } }),
    ).toMatchObject({ status: "hits", hits: [{ path: "notes/shared.md", layer: "global" }] });
    expect(
      yield* manageMemory(service, {
        scope: projectB,
        action: { kind: "page", path: "notes/shared.md" },
      }),
    ).toMatchObject({ status: "page", layer: "global", body: "Use pnpm everywhere" });
  }),
);

it.effect("#1032/AC-2 keeps a project memory of A out of project B", () =>
  Effect.gen(function* () {
    const service = fixture(layeredMemory().callTool);
    yield* manageMemory(service, {
      scope: projectA,
      action: { kind: "create", path: "notes/local.md", body: "Port 4100", layer: "project" },
    });
    expect(
      yield* manageMemory(service, { scope: projectA, action: { kind: "search", query: "Port" } }),
    ).toMatchObject({ hits: [{ path: "notes/local.md", layer: "project" }] });
    expect(
      yield* manageMemory(service, { scope: projectB, action: { kind: "search", query: "Port" } }),
    ).toEqual({ status: "hits", hits: [] });
    expect(
      yield* manageMemory(service, {
        scope: projectB,
        action: { kind: "page", path: "notes/local.md" },
      }),
    ).toEqual({ status: "missing" });
  }),
);

it.effect(
  "#1032/AC-4 browses, searches and edits each layer apart and names each hit's layer",
  () =>
    Effect.gen(function* () {
      const service = fixture(layeredMemory().callTool);
      const path = "notes/same.md";
      const run = (action: Parameters<typeof manageMemory>[1]["action"]) =>
        manageMemory(service, { scope: projectA, action });
      yield* run({ kind: "create", path, body: "global text" });
      const local = yield* run({ kind: "create", path, body: "project text", layer: "project" });
      if (local.status !== "saved") return expect.fail();
      expect(yield* run({ kind: "pages" })).toMatchObject({
        hits: expect.arrayContaining([
          expect.objectContaining({ path, layer: "global" }),
          expect.objectContaining({ path, layer: "project" }),
        ]),
      });
      expect(yield* run({ kind: "pages", layer: "global" })).toMatchObject({
        hits: [{ path, layer: "global" }],
      });
      expect(yield* run({ kind: "search", query: "text", layer: "project" })).toMatchObject({
        hits: [{ path, layer: "project" }],
      });
      expect(yield* run({ kind: "page", path, layer: "global" })).toMatchObject({
        body: "global text",
        layer: "global",
      });
      expect(
        yield* run({
          kind: "edit",
          path,
          body: "edited",
          revision: local.revision,
          layer: "project",
        }),
      ).toMatchObject({ status: "saved", layer: "project" });
      expect(yield* run({ kind: "page", path, layer: "global" })).toMatchObject({
        body: "global text",
      });
      expect(yield* run({ kind: "page", path, layer: "project" })).toMatchObject({
        body: "edited",
      });
      expect(yield* run({ kind: "overview", layer: "global" })).toMatchObject({ pages: 1 });
      expect(yield* run({ kind: "overview" })).toMatchObject({ pages: 2 });
    }),
);

it.effect(
  "#1032/AC-6 keeps an existing project memory in its project, edited without a layer",
  () =>
    Effect.gen(function* () {
      const memory = layeredMemory();
      const service = fixture(memory.callTool);
      const path = "notes/legacy.md";
      const own = ownedMemoryScope(projectA.projectId);
      yield* memory.callTool("memory_write_page", { ...own, path, body: "old", create_only: true });
      const legacy = memory.pages.get(`${own.workspace}/${own.project}/${path}`);
      if (!legacy) return expect.fail();
      const run = (action: Parameters<typeof manageMemory>[1]["action"], target = projectA) =>
        manageMemory(service, { scope: target, action });
      expect(yield* run({ kind: "page", path })).toMatchObject({ layer: "project", body: "old" });
      expect(
        yield* run({ kind: "edit", path, body: "new", revision: legacy.page_id }),
      ).toMatchObject({ status: "saved", layer: "project" });
      expect(yield* run({ kind: "page", path, layer: "global" })).toEqual({ status: "missing" });
      expect(yield* run({ kind: "page", path }, projectB)).toEqual({ status: "missing" });
    }),
);

it.effect("#1032/AC-3 saves an accepted proposal in the layer it was proposed for", () =>
  Effect.gen(function* () {
    const memory = layeredMemory();
    const service = fixture(memory.callTool);
    for (const layer of ["global", "project"] as const) {
      const path = `notes/${layer}-proposal.md`;
      const proposal = yield* manageMemory(service, {
        scope: projectA,
        action: {
          kind: "propose",
          path,
          body: "candidate",
          ...(layer === "project" ? { layer } : {}),
        },
      });
      if (proposal.status !== "proposed") return expect.fail();
      expect(
        yield* manageMemory(service, { scope: projectA, action: { kind: "suggestions" } }),
      ).toMatchObject({
        proposals: expect.arrayContaining([expect.objectContaining({ path, layer })]),
      });
      expect(
        yield* manageMemory(service, {
          scope: projectA,
          action: { kind: "review", revision: proposal.revision, decision: "accept" },
        }),
      ).toMatchObject({ status: "saved", layer });
      expect(
        yield* manageMemory(service, { scope: projectB, action: { kind: "page", path } }),
      ).toMatchObject({ status: layer === "global" ? "page" : "missing" });
    }
  }),
);
