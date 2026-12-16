import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CodexSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderEffectiveSettings,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { resolveCodexHomeLayout, materializeCodexShadowHome } from "./Drivers/CodexHomeLayout.ts";
import * as ProviderEffectiveSettingsService from "./ProviderEffectiveSettingsService.ts";

const id = ProviderInstanceId.make;
const CLAUDE = id("work");
const CODEX = id("codex_work");

// A real settings store over a temp settings file, and the real Node filesystem.
const serverSettingsLayer = ServerSettingsModule.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-effective-settings-" })),
  ),
);

const layer = ProviderEffectiveSettingsService.layer.pipe(Layer.provideMerge(serverSettingsLayer));

const claudeInstance = (config: Record<string, unknown> = {}): ProviderInstanceConfig => ({
  driver: ProviderDriverKind.make("claudeAgent"),
  config,
});
const codexInstance = (config: Record<string, unknown> = {}): ProviderInstanceConfig => ({
  driver: ProviderDriverKind.make("codex"),
  config,
});

const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const rowOf = (result: ProviderEffectiveSettings, rowId: string) =>
  result.rows.find((candidate) => candidate.id === rowId);

/**
 * Runs `use` with a temp directory as the host's home, passed through HostProcess, so no test reads
 * or writes the real home. The directory is removed when the test's scope closes.
 */
const withHost = <A, E, R>(
  env: Record<string, string>,
  use: (home: string) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3code-effective-home-" }),
      );
      return yield* use(home).pipe(
        Effect.provide(layer),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Environment, env),
      );
    }),
  );

const write = Effect.fn("writeFixture")(function* (filePath: string, contents: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fileSystem.writeFileString(filePath, contents);
});

const seed = (instances: Record<string, ProviderInstanceConfig>) =>
  Effect.gen(function* () {
    const settings = yield* ServerSettingsModule.ServerSettingsService;
    yield* settings.updateSettings({ providerInstances: instances });
  });

const readSettings = (instanceId: ProviderInstanceId) =>
  Effect.gen(function* () {
    const service = yield* ProviderEffectiveSettingsService.ProviderEffectiveSettingsService;
    return yield* service.read({ instanceId, canEdit: true });
  });

// The patch the settings page sends: the whole instance map with this instance replaced, which
// `buildProviderInstanceUpdatePatch` builds in apps/web.
const saveClaudeConfig = (config: Record<string, unknown>) =>
  Effect.gen(function* () {
    const settings = yield* ServerSettingsModule.ServerSettingsService;
    const current = yield* settings.getSettings;
    yield* settings.updateSettings({
      providerInstances: { ...current.providerInstances, [CLAUDE]: claudeInstance(config) },
    });
  });

const fingerprint = Effect.fn("fingerprint")(function* (filePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* fileSystem.stat(filePath);
  return {
    bytes: Buffer.from(yield* fileSystem.readFile(filePath)).toString("base64"),
    mtimeMs: Option.getOrUndefined(info.mtime)?.getTime(),
  };
});

// Windows has no getuid, and chmod 000 does not deny reads there; root reads a mode 000 file.
const canDenyReads = typeof process.getuid === "function" && process.getuid() !== 0;

it.layer(NodeServices.layer.pipe(Layer.provideMerge(NodeCrypto.layer)))(
  "ProviderEffectiveSettingsService against the real filesystem and settings store",
  (it) => {
    it.effect("#267/AC-1 a missing provider file yields provider defaults and no error", () =>
      withHost({}, () =>
        Effect.gen(function* () {
          yield* seed({ [CLAUDE]: claudeInstance(), [CODEX]: codexInstance() });

          const claude = yield* readSettings(CLAUDE);
          assert.deepStrictEqual(claude.unreadableFiles, []);
          assert.strictEqual(claude.nothingConfigured, true);
          for (const rowId of ["model", "reasoningEffort", "permissionMode", "autoCompaction"]) {
            assert.strictEqual(rowOf(claude, rowId)?.source, "providerDefault");
            assert.isUndefined(rowOf(claude, rowId)?.unreadable);
          }

          const codex = yield* readSettings(CODEX);
          assert.deepStrictEqual(codex.unreadableFiles, []);
          assert.strictEqual(codex.nothingConfigured, true);
          assert.strictEqual(rowOf(codex, "model")?.source, "providerDefault");
        }),
      ),
    );

    it.effect.skipIf(!canDenyReads)(
      "#267/AC-2 a provider file the process cannot read is named and its rows are unreadable",
      () =>
        withHost({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" }, (home) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const settingsFile = path.join(home, ".claude", "settings.json");
            yield* write(settingsFile, JSON.stringify({ model: "opus" }));
            yield* fileSystem.chmod(settingsFile, 0o000);
            yield* seed({ [CLAUDE]: claudeInstance({ binaryPath: "/opt/claude/bin/claude" }) });

            const result = yield* readSettings(CLAUDE);

            assert.deepStrictEqual(result.unreadableFiles, [
              { path: "~/.claude/settings.json", reason: "permissionDenied" },
            ]);
            assert.include(rowOf(result, "model"), {
              source: "providerFile",
              sourcePath: "~/.claude/settings.json",
              unreadable: true,
            });
            assert.isUndefined(rowOf(result, "model")?.value);
            // Rows from other sources stay intact.
            assert.include(rowOf(result, "autoCompaction"), {
              source: "hostEnv",
              value: "400000",
            });
            assert.include(rowOf(result, "binaryPath"), {
              source: "appSetting",
              value: "/opt/claude/bin/claude",
              editable: true,
            });
          }),
        ),
    );

    it.effect("#267/AC-2 a malformed Claude settings file is reported as invalid content", () =>
      withHost({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" }, (home) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          yield* write(path.join(home, ".claude", "settings.json"), '{ "model": "opus", ');
          yield* seed({ [CLAUDE]: claudeInstance({ launchArgs: "--chrome" }) });

          const result = yield* readSettings(CLAUDE);

          assert.deepStrictEqual(result.unreadableFiles, [
            { path: "~/.claude/settings.json", reason: "invalidContent" },
          ]);
          assert.include(rowOf(result, "model"), { source: "providerFile", unreadable: true });
          assert.include(rowOf(result, "autoCompaction"), { source: "hostEnv", value: "400000" });
          assert.strictEqual(rowOf(result, "launchArgs")?.source, "appSetting");
        }),
      ),
    );

    it.effect("#267/AC-2 a malformed Codex config file is reported as invalid content", () =>
      withHost({}, (home) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          yield* write(path.join(home, ".codex", "config.toml"), 'model = "gpt-5-codex\n[broken');
          yield* seed({ [CODEX]: codexInstance({ binaryPath: "/opt/codex/bin/codex" }) });

          const result = yield* readSettings(CODEX);

          assert.deepStrictEqual(result.unreadableFiles, [
            { path: "~/.codex/config.toml", reason: "invalidContent" },
          ]);
          assert.include(rowOf(result, "model"), { source: "providerFile", unreadable: true });
          assert.include(rowOf(result, "binaryPath"), {
            source: "appSetting",
            value: "/opt/codex/bin/codex",
          });
        }),
      ),
    );

    it.effect.skipIf(!symlinksSupported)(
      "#267/AC-2 a Codex shadow home reports the shared config the driver links into it",
      () =>
        withHost({}, (home) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const sharedHome = path.join(home, "codex-shared");
            const shadowHome = path.join(home, "codex-shadow");
            yield* write(
              path.join(sharedHome, "config.toml"),
              'model = "gpt-5-codex"\napproval_policy = "on-request"\n',
            );
            const config = { homePath: sharedHome, shadowHomePath: shadowHome };
            yield* seed({ [CODEX]: codexInstance(config) });
            // The way CodexDriver sets the shadow home up before it launches the app-server.
            yield* materializeCodexShadowHome(
              yield* resolveCodexHomeLayout(decodeCodexSettings(config)),
            );
            assert.strictEqual(
              yield* fileSystem.readLink(path.join(shadowHome, "config.toml")),
              path.join(sharedHome, "config.toml"),
            );

            const result = yield* readSettings(CODEX);

            assert.deepStrictEqual(result.unreadableFiles, []);
            assert.include(rowOf(result, "model"), {
              source: "providerFile",
              value: "gpt-5-codex",
              sourcePath: "~/codex-shadow/config.toml",
            });
            assert.strictEqual(rowOf(result, "permissionMode")?.value, "on-request");
          }),
        ),
    );

    it.effect("#267/AC-3 saving autoCompactWindow makes the next read report an app setting", () =>
      withHost({}, () =>
        Effect.gen(function* () {
          yield* seed({ [CLAUDE]: claudeInstance() });
          assert.strictEqual(
            rowOf(yield* readSettings(CLAUDE), "autoCompaction")?.source,
            "providerDefault",
          );

          yield* saveClaudeConfig({ autoCompactWindow: "300000" });

          assert.include(rowOf(yield* readSettings(CLAUDE), "autoCompaction"), {
            source: "appSetting",
            key: "autoCompactWindow",
            value: "300000",
            editable: true,
          });
        }),
      ),
    );

    it.effect.each([
      { form: "an empty string", cleared: { autoCompactWindow: "" } },
      { form: "an omitted key", cleared: {} },
    ])(
      "#267/AC-3 clearing autoCompactWindow as $form falls back to the host variable, the file, then the default",
      ({ cleared }) =>
        withHost({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" }, (home) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const settingsFile = path.join(home, ".claude", "settings.json");
            yield* write(settingsFile, JSON.stringify({ autoCompactWindow: 250000 }));
            yield* seed({ [CLAUDE]: claudeInstance({ autoCompactWindow: "300000" }) });

            yield* saveClaudeConfig(cleared);
            assert.include(rowOf(yield* readSettings(CLAUDE), "autoCompaction"), {
              source: "hostEnv",
              key: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
              value: "400000",
              editable: true,
            });

            const withoutHostVariable = readSettings(CLAUDE).pipe(
              Effect.provideService(HostProcess.Environment, {}),
            );
            assert.include(rowOf(yield* withoutHostVariable, "autoCompaction"), {
              source: "providerFile",
              key: "autoCompactWindow",
              value: "250000",
            });

            yield* write(settingsFile, JSON.stringify({ model: "opus" }));
            const fallback = rowOf(yield* withoutHostVariable, "autoCompaction");
            assert.include(fallback, { source: "providerDefault", editable: true });
            assert.isUndefined(fallback?.value);
          }),
        ),
    );

    it.effect.skipIf(!symlinksSupported)(
      "#267/AC-4 the provider files are byte-identical after every read and edit",
      () =>
        withHost({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" }, (home) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const claudeFile = path.join(home, ".claude", "settings.json");
            const sharedConfig = path.join(home, "codex-shared", "config.toml");
            yield* write(claudeFile, JSON.stringify({ model: "opus", effortLevel: "high" }));
            yield* write(sharedConfig, 'model = "gpt-5-codex"\n');
            const codexConfig = {
              homePath: path.dirname(sharedConfig),
              shadowHomePath: path.join(home, "codex-shadow"),
            };
            yield* seed({ [CLAUDE]: claudeInstance(), [CODEX]: codexInstance(codexConfig) });
            yield* materializeCodexShadowHome(
              yield* resolveCodexHomeLayout(decodeCodexSettings(codexConfig)),
            );
            const before = [yield* fingerprint(claudeFile), yield* fingerprint(sharedConfig)];

            yield* readSettings(CLAUDE);
            yield* readSettings(CODEX);
            yield* saveClaudeConfig({ autoCompactWindow: "350000" });
            yield* readSettings(CLAUDE);
            yield* saveClaudeConfig({ autoCompactWindow: "" });
            yield* readSettings(CLAUDE);

            assert.deepStrictEqual(
              [yield* fingerprint(claudeFile), yield* fingerprint(sharedConfig)],
              before,
            );
          }),
        ),
    );
  },
);
