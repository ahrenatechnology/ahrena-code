// @effect-diagnostics nodeBuiltinImport:off - the tests hash fixture bytes with node:crypto.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import {
  MAC_VPN_ENGINE_EXTRA_RESOURCES,
  OPENVPN_RESOURCE_PATH,
  fetchPinnedSource,
  readVpnEnginePins,
  stageVpnEngine,
  verifySha256,
  vpnEngineDistDir,
  vpnEngineSigningIdentifier,
} from "./vpn-engine.ts";

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const REPO_ROOT = new URL("../..", import.meta.url).pathname;

const failureOf = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >,
) =>
  effect.pipe(
    Effect.exit,
    Effect.map((exit) => (Exit.isFailure(exit) ? exit.cause.toString() : undefined)),
  );

it.layer(NodeServices.layer)("VPN engine sources", (it) => {
  it.effect("#440/AC-2 accepts a tarball that matches its pinned checksum", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const file = `${dir}/openvpn.tar.gz`;
      yield* fs.writeFileString(file, "pinned bytes");
      yield* verifySha256(file, sha256("pinned bytes"));
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 fails the build when the checksum differs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const file = `${dir}/openvpn.tar.gz`;
      yield* fs.writeFileString(file, "tampered bytes");
      const exit = yield* Effect.exit(verifySha256(file, sha256("pinned bytes")));
      assert.isTrue(Exit.isFailure(exit));
      const message = Exit.isFailure(exit) ? String(exit.cause) : "";
      assert.include(message, "VpnEngineChecksumError");
      assert.include(message, sha256("tampered bytes"));
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 deletes a download whose checksum differs instead of caching it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(`${dir}/source`, "served bytes");
      const destination = `${dir}/openvpn.tar.gz`;
      const failure = yield* failureOf(
        fetchPinnedSource({
          url: `file://${dir}/source`,
          sha256: sha256("pinned bytes"),
          destination,
        }),
      );
      assert.include(failure ?? "", "VpnEngineChecksumError");
      assert.isFalse(yield* fs.exists(destination));
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a cached tarball that already matches without downloading", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const destination = `${dir}/openvpn.tar.gz`;
      yield* fs.writeFileString(destination, "pinned bytes");
      // The URL cannot be fetched, so success proves the cache was used.
      yield* fetchPinnedSource({
        url: `file://${dir}/missing`,
        sha256: sha256("pinned bytes"),
        destination,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 pins every source by version and a SHA-256 for both architectures", () =>
    Effect.gen(function* () {
      const pins = yield* readVpnEnginePins(REPO_ROOT);
      const hex = /^[0-9a-f]{64}$/;
      for (const hash of [
        pins.openvpn.sha256,
        pins.openssl.sha256,
        pins.ssmPlugin.sha256,
        pins.go.arm64.sha256,
        pins.go.x64.sha256,
      ]) {
        assert.match(hash, hex);
      }
      assert.match(pins.openvpn.version, /^2\.6\.\d+$/);
      assert.match(pins.openssl.version, /^3\.\d+\.\d+$/);
      assert.include(pins.openvpn.url, pins.openvpn.version);
      assert.include(pins.ssmPlugin.url, pins.ssmPlugin.version);
      assert.include(pins.go.arm64.url, "darwin-arm64");
      assert.include(pins.go.x64.url, "darwin-amd64");
    }),
  );
});

it("#440/AC-1 maps each architecture to its own build output and resource paths", () => {
  assert.strictEqual(vpnEngineDistDir("arm64"), "native/vpn-engine/dist/arm64");
  assert.strictEqual(vpnEngineDistDir("x64"), "native/vpn-engine/dist/x64");
  assert.deepStrictEqual(
    MAC_VPN_ENGINE_EXTRA_RESOURCES.map((resource) => resource.to),
    ["vpn", "ssm"],
  );
});

it("#440/AC-1 signs the engine binaries with their own identifiers and nothing else", () => {
  const resources = "/x/Ahrena Code.app/Contents/Resources";
  assert.strictEqual(
    vpnEngineSigningIdentifier(`${resources}/vpn/openvpn`),
    "technology.ahrena.code.openvpn",
  );
  assert.strictEqual(
    vpnEngineSigningIdentifier(`${resources}/ssm/session-manager-plugin`),
    "technology.ahrena.code.ssm-plugin",
  );
  assert.isUndefined(vpnEngineSigningIdentifier(`${resources}/apple-speech/t3-apple-speech`));
  assert.isUndefined(vpnEngineSigningIdentifier("/tmp/vpn/openvpn"));
});

const stage = (arch: "arm64" | "x64", required: boolean, platform: "mac" | "linux" = "mac") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const built = `${root}/${vpnEngineDistDir(arch)}`;
    yield* fs.makeDirectory(`${built}/vpn`, { recursive: true });
    yield* fs.writeFileString(`${built}/vpn/openvpn`, "openvpn");
    const stageResourcesDir = `${root}/stage`;
    const exit = yield* stageVpnEngine({ repoRoot: root, stageResourcesDir, platform, arch }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: required ? { AHRENA_REQUIRE_VPN_ENGINE: "true" } : {},
          }),
        ),
      ),
      Effect.exit,
    );
    const stagedOpenvpn = yield* fs
      .readFileString(`${stageResourcesDir}/vpn-engine/${OPENVPN_RESOURCE_PATH}`)
      .pipe(Effect.option);
    const stageDirExists = yield* fs.exists(`${stageResourcesDir}/vpn-engine`);
    return { exit, stagedOpenvpn, stageDirExists };
  }).pipe(Effect.scoped);

it.layer(NodeServices.layer)("stageVpnEngine", (it) => {
  it.effect("#440/AC-1 copies the built binary to Resources/vpn/openvpn for its architecture", () =>
    Effect.gen(function* () {
      const { exit, stagedOpenvpn } = yield* stage("arm64", false);
      assert.isTrue(Exit.isSuccess(exit));
      assert.deepStrictEqual(stagedOpenvpn, Option.some("openvpn"));
    }),
  );

  it.effect("#440/AC-1 refuses to package a release when the engine was not built", () =>
    Effect.gen(function* () {
      const { exit } = yield* stage("x64", true);
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "VpnEngineMissingError");
      assert.include(String(exit), "ssm/session-manager-plugin");
    }),
  );

  it.effect("stages nothing off macOS", () =>
    Effect.gen(function* () {
      const { exit, stageDirExists } = yield* stage("x64", true, "linux");
      assert.isTrue(Exit.isSuccess(exit));
      assert.isFalse(stageDirExists);
    }),
  );
});
