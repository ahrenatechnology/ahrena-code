import {
  ProjectId,
  MessageId,
  ThreadId,
  TurnItemId,
  knowledgeSourceNames,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Projection from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import {
  makeMessage,
  makeThread,
  makeDynamicToolItem,
  messageUpdatedEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Store from "../persistence/KnowledgeImportStore.ts";
import { knowledge } from "./knowledgeImport.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  connect,
  providers,
  resolveSource,
  type KnowledgeSourceProvider,
  type SourceScope,
} from "./knowledgeSources.ts";

it.effect(
  "#697/AC-9 #697/AC-10 accepts only a unique binding and leaves source bytes untouched",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ directory: process.cwd() }),
      );
      const directory = path.join(root, "memory");
      yield* fs.makeDirectory(directory);
      const file = path.join(directory, "MEMORY.md");
      const text = "Decision: Use queues";
      yield* fs.writeFileString(file, text);
      const binding = { projectId: "p", root, source: "claude", account: "fixture", directory };
      const resolve = (rows: readonly (typeof binding)[]) =>
        resolveSource(
          { root, projectId: ProjectId.make("p"), bindings: JSON.stringify(rows) },
          "claude",
        );
      assert.isUndefined(yield* resolve([binding, binding]));
      assert.isUndefined(yield* resolve([{ ...binding, projectId: "other" }]));
      const source = yield* resolve([binding]);
      if (!source) return assert.fail();
      const batch = yield* source.read(0);
      assert.equal(batch.documents[0]?.text, text);
      assert.equal(yield* fs.readFileString(file), text);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "#786/AC-1 #786/AC-2 #786/AC-5 paginates local active and archived history past filtered pages without deleted or foreign threads",
  () =>
    Effect.gen(function* () {
      const projections = yield* Projection.ProjectionStoreV2;
      const projectId = ProjectId.make("fixture");
      const now = DateTime.makeUnsafe(1000);
      for (const name of ["active", "archive", "deleted", "foreign"]) {
        const id = ThreadId.make(name);
        yield* projections.apply(
          threadCreatedEvent(
            name,
            makeThread(id, now, {
              projectId: name === "foreign" ? ProjectId.make("other") : projectId,
              deletedAt: name === "deleted" ? now : null,
              archivedAt: name === "archive" ? now : null,
            }),
          ),
        );
        for (let n = 0; n < (name === "active" ? 122 : 1); n++) {
          const key = name + "-" + n;
          const msg = makeMessage(
            id,
            MessageId.make(key),
            n === 121 ? DateTime.makeUnsafe(2000) : now,
            {
              text: "Decidimos manter " + key,
              streaming: n > 0 && n < 121,
            },
          );
          yield* projections.apply(messageUpdatedEvent("msg-" + key, msg));
          yield* projections.apply(
            turnItemUpdatedEvent("item-" + key, {
              ...makeDynamicToolItem(id, TurnItemId.make(key), now),
              ordinal: n + 1,
              type: "assistant_message",
              messageId: msg.id,
              streaming: msg.streaming,
              text: msg.text,
            }),
          );
        }
      }
      let cursor = 0;
      const found: string[] = [];
      for (let page = 0; page < 30; page++) {
        const source = yield* resolveSource(
          { root: "/fixture", projectId, projections, bindings: "[]" },
          "ahrena",
        );
        if (!source) return assert.fail();
        const batch = yield* source.read(cursor);
        assert.isAtMost(batch.documents.length, 32);
        found.push(...batch.documents.map((d) => d.reference));
        if (batch.complete) break;
        cursor += batch.consumed ?? batch.documents.length;
      }
      assert.deepEqual(found.sort(), ["active-0", "active-121", "archive-0"]);
      const store = yield* Store.make;
      const selection = {
        source: "ahrena",
        provider: "local",
        destination: "project",
        from: 1000,
        to: 1000,
        categories: ["decision"],
      } as const;
      const reads: number[] = [];
      const deps = {
        store,
        environmentId: "env",
        projectId,
        actor: "reviewer",
        allowed: Effect.succeed(true),
        launch: (job: Effect.Effect<void>) => job,
        resolve: resolveSource(
          { root: "/fixture", projectId, projections, bindings: "[]" },
          "ahrena",
        ).pipe(
          Effect.map(
            (source) =>
              source && {
                ...source,
                read: (position: number) => {
                  reads.push(position);
                  return reads.length === 2
                    ? Effect.fail("unavailable" as const)
                    : source.read(position);
                },
              },
          ),
        ),
      };
      const preview = yield* knowledge(deps, selection, { kind: "preview" });
      if (preview.status !== "knowledgePreview") return assert.fail();
      yield* knowledge(deps, selection, { kind: "start", digest: preview.digest, confirmed: true });
      const failed = yield* knowledge(deps, selection, { kind: "status" });
      if (failed.status !== "knowledgeProgress") return assert.fail();
      assert.equal(failed.phase, "failed");
      assert.isAbove(failed.cursor, 0);
      const resumeIndex = reads.length;
      yield* knowledge(deps, selection, { kind: "resume" });
      assert.equal(reads[resumeIndex], failed.cursor);
      const status = yield* knowledge(deps, selection, { kind: "status" });
      if (status.status !== "knowledgeProgress") return assert.fail();
      assert.equal(status.phase, "complete");
      assert.deepEqual(status.pending.map((i) => i.summary).sort(), [
        "Decidimos manter active-0",
        "Decidimos manter archive-0",
      ]);
    }).pipe(
      Effect.provide(
        Projection.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provide(NodeCrypto.layerDigest),
        ),
      ),
    ),
);

it.effect(
  "#1141/AC-1 #1141/AC-4 every existing source is a provider that declares its limits",
  () =>
    Effect.gen(function* () {
      assert.deepEqual(Object.keys(providers).sort(), [...knowledgeSourceNames].sort());
      for (const name of knowledgeSourceNames) {
        const { limits } = providers[name];
        assert.isAtLeast(limits.pageSize, 1);
        assert.isAtMost(limits.pageSize, 100);
        assert.isTrue(limits.readsPerRun === null || limits.readsPerRun >= 1);
      }
      const ctx = { root: "/fixture", projectId: ProjectId.make("p"), bindings: "[]" };
      assert.deepEqual(yield* providers["github-issue"].scopes(ctx), []);
      const bound = JSON.stringify([
        { projectId: "p", root: "/fixture", source: "github-pr", account: "a", directory: "o/r" },
      ]);
      assert.deepEqual(yield* providers["github-pr"].scopes({ ...ctx, bindings: bound }), [
        { account: "a", directory: "o/r" },
      ]);
    }),
);

it.effect(
  "#1141/AC-5 a provider added only by implementing the contract imports through the same flow",
  () =>
    Effect.gen(function* () {
      const scopes: SourceScope[] = [{ account: "fixture", directory: "workspace" }];
      const texts = ["Decision: Use tokens", "Lesson: avoid offsets", "Decision: Keep pages"];
      const provider: KnowledgeSourceProvider = {
        limits: { pageSize: 1, readsPerRun: null },
        scopes: () => Effect.succeed(scopes),
        open: (_ctx, scope) =>
          Effect.succeed({
            identity: "fixture-tool",
            ...scope,
            read: (cursor) => {
              const index = typeof cursor === "string" ? Number(cursor.slice(4)) : 0;
              return Effect.succeed({
                documents: [
                  {
                    reference: "item-" + index,
                    author: "a",
                    occurredAt: 20,
                    text: texts[index] ?? "",
                  },
                ],
                next: "tok-" + (index + 1),
                complete: index === texts.length - 1,
              });
            },
          }),
      };
      const ctx = { root: "/fixture", projectId: ProjectId.make("p"), bindings: "[]" };
      const store = yield* Store.make;
      const selection = {
        source: "github-issue",
        provider: "local",
        destination: "project",
        from: 1,
        to: 30,
        categories: ["decision"],
      } as const;
      const deps = {
        store,
        environmentId: "env",
        projectId: "p",
        actor: "reviewer",
        allowed: Effect.succeed(true),
        launch: (job: Effect.Effect<void>) => job,
        resolve: connect(provider, ctx),
      };
      const preview = yield* knowledge(deps, selection, { kind: "preview" });
      if (preview.status !== "knowledgePreview") return assert.fail();
      assert.deepEqual([preview.account, preview.directory], ["fixture", "workspace"]);
      yield* knowledge(deps, selection, { kind: "start", digest: preview.digest, confirmed: true });
      const status = yield* knowledge(deps, selection, { kind: "status" });
      if (status.status !== "knowledgeProgress") return assert.fail();
      assert.equal(status.phase, "complete");
      assert.deepEqual(status.pending.map((i) => i.summary).sort(), ["Keep pages", "Use tokens"]);
      scopes.push({ account: "other", directory: "workspace" });
      assert.isUndefined(yield* connect(provider, ctx));
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
