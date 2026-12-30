import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/Ahrena Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/Ahrena Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("#1053/AC-2 reads AHRENA_CODE_HOME and ignores T3CODE_HOME", () =>
    Effect.gen(function* () {
      const canonical = yield* makeEnvironment(
        {},
        { AHRENA_CODE_HOME: "/canonical", T3CODE_HOME: "/legacy" },
      );
      const legacy = yield* makeEnvironment({}, { T3CODE_HOME: "/legacy" });
      assert.equal(canonical.baseDir, "/canonical");
      assert.equal(legacy.baseDir, "/Users/alice/.ahrena-code");
    }),
  );

  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.ahrena-code/dev");
      assert.equal(production.stateDir, "/Users/alice/.ahrena-code/userdata");
    }),
  );

  it.effect("gives a packaged local build the Dev identity and its own home (#1066/AC-1)", () =>
    Effect.gen(function* () {
      const local = yield* makeEnvironment({ isPackaged: true, isLocalBuild: true });
      const release = yield* makeEnvironment({ isPackaged: true });

      assert.equal(local.displayName, "Ahrena Code (Dev)");
      assert.equal(local.appUserModelId, "technology.ahrena.code.dev");
      assert.equal(local.linuxDesktopEntryName, "technology.ahrena.code.Development.desktop");
      assert.equal(local.baseDir, "/Users/alice/.ahrena-code-dev");
      assert.equal(local.stateDir, "/Users/alice/.ahrena-code-dev/userdata");
      assert.isFalse(local.isDevelopment);
      assert.equal(release.displayName, "Ahrena Code (Beta)");
      assert.equal(release.appUserModelId, "technology.ahrena.code");
      assert.equal(release.baseDir, "/Users/alice/.ahrena-code");
    }),
  );
});
