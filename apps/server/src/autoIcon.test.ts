import {
  AGENT_AVATAR_NAMES,
  AUTO_ICON_MAX_BYTES,
  FRAMEWORK_AGENTS,
  AutoIconError,
  type ImageGenerationModel,
  type ImageModelFailure,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as AutoIcon from "./autoIcon.ts";
import * as ServerConfig from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]);
const WEBP = Uint8Array.from([
  ...new TextEncoder().encode("RIFF"),
  0,
  0,
  0,
  0,
  ...new TextEncoder().encode("WEBPVP8 "),
]);
const MODEL: ImageGenerationModel = { source: "openai", model: "gpt-image-1" };

interface FakeModels {
  readonly calls: Array<string>;
  readonly prompts: Array<string>;
  failWith?: ImageModelFailure;
  readonly reply?: Uint8Array;
}

const fakeImageModels = (fake: FakeModels) =>
  Layer.succeed(
    AutoIcon.ImageModels,
    AutoIcon.ImageModels.of({
      catalog: Effect.sync(() => {
        fake.calls.push("catalog");
        return { sources: [] };
      }),
      generate: (_model, prompt) =>
        Effect.suspend(() => {
          fake.calls.push("generate");
          fake.prompts.push(prompt);
          return fake.failWith === undefined
            ? Effect.succeed(fake.reply ?? PNG)
            : Effect.fail(new AutoIcon.ImageModelError({ reason: fake.failWith }));
        }),
    }),
  );

const withAutoIcon = <A, E>(
  settings: Parameters<typeof ServerSettingsService.layerTest>[0],
  fake: FakeModels,
  body: Effect.Effect<A, E, AutoIcon.AutoIconService | ServerSettingsService>,
) =>
  body.pipe(
    Effect.provide(
      AutoIcon.layer.pipe(
        Layer.provide(fakeImageModels(fake)),
        Layer.provideMerge(ServerSettingsService.layerTest(settings)),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auto-icon-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const isAutoIconError = Schema.is(AutoIconError);

/** The typed reason, or the tag of a failure that is not an Auto icon error. */
const reasonOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(effect), (error) => (isAutoIconError(error) ? error.reason : error._tag));

const newFake = (): FakeModels => ({ calls: [], prompts: [] });

const revision = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  return (yield* settings.getSettings).autoIconRevision;
});

describe("Ahrena Auto icon", () => {
  it.effect(
    "#1193/AC-1 with no image model, makes no model request and refuses to generate, while upload, accept and remove work",
    () => {
      const fake = newFake();
      return withAutoIcon(
        {},
        fake,
        Effect.gen(function* () {
          const icons = yield* AutoIcon.AutoIconService;
          assert.equal(yield* reasonOf(icons.generate({})), "no-model");
          const preview = yield* icons.upload(PNG);
          yield* icons.accept(preview.previewId);
          assert.notEqual(yield* revision, "");
          assert.deepStrictEqual((yield* icons.current)?.mimeType, "image/png");
          yield* icons.remove;
          assert.equal(yield* revision, "");
          assert.equal(yield* icons.current, null);
          assert.deepStrictEqual(fake.calls, []);
        }),
      );
    },
  );

  it.effect("#1193/AC-2 asks the configured sources for their image models", () => {
    const fake = newFake();
    return withAutoIcon(
      {},
      fake,
      Effect.gen(function* () {
        const icons = yield* AutoIcon.AutoIconService;
        assert.deepStrictEqual(yield* icons.catalog, { sources: [] });
        assert.deepStrictEqual(fake.calls, ["catalog"]);
      }),
    );
  });

  it.effect(
    "#1193/AC-3 previews a generated icon without applying it, accepts it with a new revision, and removes it",
    () => {
      const fake = newFake();
      return withAutoIcon(
        { imageGenerationModel: MODEL, autoDisplayName: "Ari" },
        fake,
        Effect.gen(function* () {
          const icons = yield* AutoIcon.AutoIconService;
          const preview = yield* icons.generate({ description: "a calm owl" });
          assert.equal(preview.mimeType, "image/png");
          assert.equal(preview.dataBase64, Buffer.from(PNG).toString("base64"));
          assert.equal(yield* revision, "");
          assert.equal(yield* icons.current, null);
          assert.include(fake.prompts[0], "Ari");
          assert.include(fake.prompts[0], "a calm owl");

          yield* icons.accept(preview.previewId);
          const first = yield* revision;
          assert.notEqual(first, "");
          assert.deepStrictEqual((yield* icons.current)?.bytes, PNG);

          const next = yield* icons.upload(JPEG);
          yield* icons.accept(next.previewId);
          assert.notEqual(yield* revision, first);
          assert.equal((yield* icons.current)?.mimeType, "image/jpeg");

          yield* icons.remove;
          assert.equal(yield* revision, "");
          assert.equal(yield* icons.current, null);
          assert.equal(yield* reasonOf(icons.accept(preview.previewId)), "preview-expired");
        }),
      );
    },
  );

  it.effect("#1193/AC-5 rejects a wrong type or an oversized upload and changes nothing", () => {
    const fake = newFake();
    return withAutoIcon(
      {},
      fake,
      Effect.gen(function* () {
        const icons = yield* AutoIcon.AutoIconService;
        const applied = yield* icons.upload(WEBP);
        yield* icons.accept(applied.previewId);
        const before = yield* revision;

        const pdf = new TextEncoder().encode("%PDF-1.7");
        assert.equal(yield* reasonOf(icons.upload(pdf)), "invalid-type");
        const huge = new Uint8Array(AUTO_ICON_MAX_BYTES + 1);
        huge.set(PNG);
        assert.equal(yield* reasonOf(icons.upload(huge)), "too-large");

        assert.equal(yield* revision, before);
        assert.equal((yield* icons.current)?.mimeType, "image/webp");
      }),
    );
  });

  it.effect.each(["unavailable", "refused", "quota"] as const)(
    "#1193/AC-4 maps a %s model failure to its typed error and keeps the applied icon",
    (failure) => {
      const fake = newFake();
      return withAutoIcon(
        { imageGenerationModel: MODEL },
        fake,
        Effect.gen(function* () {
          const icons = yield* AutoIcon.AutoIconService;
          const applied = yield* icons.upload(JPEG);
          yield* icons.accept(applied.previewId);
          const before = yield* revision;
          fake.failWith = failure;
          assert.equal(yield* reasonOf(icons.generate({})), failure);
          assert.equal(yield* revision, before);
          assert.equal((yield* icons.current)?.mimeType, "image/jpeg");
        }),
      );
    },
  );

  it.effect("#1193/AC-4 treats a model reply that is not an image as unavailable", () => {
    const fake: FakeModels = { ...newFake(), reply: new TextEncoder().encode("<html>") };
    return withAutoIcon(
      { imageGenerationModel: MODEL },
      fake,
      Effect.gen(function* () {
        const icons = yield* AutoIcon.AutoIconService;
        assert.equal(yield* reasonOf(icons.generate({})), "unavailable");
        assert.equal(yield* icons.current, null);
      }),
    );
  });
});

const agentRevisions = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  return (yield* settings.getSettings).agentAvatarRevisions;
});

describe("Agent avatars", () => {
  it.effect(
    "#P1/AC-2 previews an agent's upload, applies it on accept with that agent's revision, keeps it on discard and clears it on remove",
    () =>
      withAutoIcon(
        {},
        newFake(),
        Effect.gen(function* () {
          const icons = yield* AutoIcon.AutoIconService;
          const preview = yield* icons.upload(PNG);
          assert.equal(preview.dataBase64, Buffer.from(PNG).toString("base64"));
          assert.equal(yield* icons.agentAvatar("athena"), null);

          yield* icons.acceptAgentAvatar("athena", preview.previewId);
          const first = (yield* agentRevisions).athena;
          assert.isString(first);
          assert.notEqual(first, "");
          assert.equal((yield* agentRevisions).argos, undefined);
          assert.deepStrictEqual((yield* icons.agentAvatar("athena"))?.bytes, PNG);
          assert.equal(yield* icons.agentAvatar("argos"), null);

          yield* icons.upload(JPEG);
          assert.equal((yield* agentRevisions).athena, first);
          assert.equal((yield* icons.agentAvatar("athena"))?.mimeType, "image/png");

          const next = yield* icons.upload(WEBP);
          yield* icons.acceptAgentAvatar("athena", next.previewId);
          assert.notEqual((yield* agentRevisions).athena, first);
          assert.equal((yield* icons.agentAvatar("athena"))?.mimeType, "image/webp");

          yield* icons.removeAgentAvatar("athena");
          assert.equal((yield* agentRevisions).athena, "");
          assert.equal(yield* icons.agentAvatar("athena"), null);
          assert.equal(
            yield* reasonOf(icons.acceptAgentAvatar("athena", next.previewId)),
            "preview-expired",
          );
        }),
      ),
  );

  it.effect(
    "#P1/AC-3 rejects a wrong type or an oversized upload and keeps the agent's avatar",
    () =>
      withAutoIcon(
        {},
        newFake(),
        Effect.gen(function* () {
          const icons = yield* AutoIcon.AutoIconService;
          const applied = yield* icons.upload(JPEG);
          yield* icons.acceptAgentAvatar("iris", applied.previewId);
          const before = yield* agentRevisions;

          assert.equal(
            yield* reasonOf(icons.upload(new TextEncoder().encode("%PDF-1.7"))),
            "invalid-type",
          );
          const huge = new Uint8Array(AUTO_ICON_MAX_BYTES + 1);
          huge.set(PNG);
          assert.equal(yield* reasonOf(icons.upload(huge)), "too-large");

          assert.deepStrictEqual(yield* agentRevisions, before);
          assert.equal((yield* icons.agentAvatar("iris"))?.mimeType, "image/jpeg");
        }),
      ),
  );

  it.effect("#P1/AC-5 keeps the Auto icon and an agent's avatar apart", () =>
    withAutoIcon(
      {},
      newFake(),
      Effect.gen(function* () {
        const icons = yield* AutoIcon.AutoIconService;
        const auto = yield* icons.upload(PNG);
        yield* icons.accept(auto.previewId);
        const autoRevision = yield* revision;

        const athena = yield* icons.upload(JPEG);
        yield* icons.acceptAgentAvatar("athena", athena.previewId);
        assert.equal(yield* revision, autoRevision);
        assert.equal((yield* icons.current)?.mimeType, "image/png");

        yield* icons.remove;
        assert.equal((yield* icons.agentAvatar("athena"))?.mimeType, "image/jpeg");
        assert.notEqual((yield* agentRevisions).athena, "");

        yield* icons.removeAgentAvatar("athena");
        assert.equal(yield* revision, "");
      }),
    ),
  );
});

const avatarsUpdatedAt = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  return (yield* settings.getSettings).agentAvatarsUpdatedAt;
});

describe("Avatar state timestamp", () => {
  it.effect(
    "#S1/AC-2 moves forward on accepting or removing an agent avatar and the Auto icon",
    () =>
      withAutoIcon(
        {},
        newFake(),
        Effect.gen(function* () {
          const icons = yield* AutoIcon.AutoIconService;
          assert.equal(yield* avatarsUpdatedAt, "");
          let previous = 0;
          const advanced = Effect.gen(function* () {
            const next = Date.parse(yield* avatarsUpdatedAt);
            assert.isAbove(next, previous);
            previous = next;
          });
          const steps = [
            Effect.flatMap(icons.upload(PNG), (p) =>
              icons.acceptAgentAvatar("athena", p.previewId),
            ),
            icons.removeAgentAvatar("athena"),
            Effect.flatMap(icons.upload(PNG), (p) => icons.accept(p.previewId)),
            icons.remove,
          ];
          for (const step of steps) {
            yield* TestClock.adjust("1 second");
            yield* step;
            yield* advanced;
          }
        }),
      ),
  );
});

describe("Agent avatar names", () => {
  it.effect(
    "#P1/AC-4 are exactly the agents with a cartoon avatar in the app, the catalog included",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const files = yield* fs.readDirectory(
          new URL("../../web/public/agents/cartoon/", import.meta.url).pathname,
        );
        const cartoon = files
          // Auto's Mentor image lives beside them; Auto keeps its own icon.
          .filter((file) => file.endsWith(".jpg") && file !== "auto-character.jpg")
          .map((file) => file.slice(0, -".jpg".length))
          .toSorted();
        assert.deepStrictEqual([...AGENT_AVATAR_NAMES].toSorted(), cartoon);
        for (const agent of FRAMEWORK_AGENTS) assert.include(AGENT_AVATAR_NAMES, agent.name);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
