import { ProjectId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts";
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
import { resolveSource } from "./knowledgeSources.ts";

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
