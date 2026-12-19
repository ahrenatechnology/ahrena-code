import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";

import {
  MAC_VPN_HELPER_EXTRA_FILES,
  VPN_CLIENT_BINARY,
  VPN_HELPER_BINARY,
  VPN_HELPER_BUNDLE_PROGRAM,
  VPN_HELPER_PLIST,
  VPN_HELPER_PLIST_SOURCE,
  bundleProgramOf,
  parseCodesignDetails,
  stageVpnHelper,
  vpnHelperDistDir,
  vpnHelperSigningIdentifier,
} from "./vpn-helper.ts";
import { OPENVPN_RESOURCE_PATH } from "./vpn-engine.ts";

const CLIENT_ID = "technology.ahrena.code.vpn-client";
const HELPER_ID = "technology.ahrena.code.vpn-helper";
const CDHASH = "a".repeat(40);

const details = (input: {
  identifier: string;
  cdhash?: string;
  runtime?: boolean;
  adhoc?: boolean;
}) =>
  [
    `Identifier=${input.identifier}`,
    `CodeDirectory v=20500 size=900 flags=${input.runtime === false ? "0x0(none)" : "0x10000(runtime)"} hashes=3+2 location=embedded`,
    input.adhoc ? "Signature=adhoc" : "Authority=Developer ID Application: Example (ABCDE12345)",
    `CDHash=${input.cdhash ?? CDHASH}`,
  ].join("\n");

const signedDetails = (file: string) =>
  Effect.succeed(details({ identifier: file.endsWith(VPN_CLIENT_BINARY) ? CLIENT_ID : HELPER_ID }));

it("#443/AC-1 stages the daemon where its plist says it is, relative to the bundle", () => {
  assert.strictEqual(VPN_HELPER_BUNDLE_PROGRAM, `Contents/MacOS/${VPN_HELPER_BINARY}`);
  const macOsDir = MAC_VPN_HELPER_EXTRA_FILES.find((entry) => entry.to === "MacOS");
  assert.isDefined(macOsDir);
  assert.deepStrictEqual(
    MAC_VPN_HELPER_EXTRA_FILES.map((entry) => entry.to),
    ["MacOS", "Library/LaunchDaemons"],
  );
});

it.layer(NodeServices.layer)("the launchd plist template", (it) => {
  it.effect(
    "#443/AC-1 names the staged helper as its BundleProgram and its own file as Label",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        // The test runs from the repository root, like the other script tests (#443).
        const text = yield* fs.readFileString(VPN_HELPER_PLIST_SOURCE);
        assert.strictEqual(bundleProgramOf(text), VPN_HELPER_BUNDLE_PROGRAM);
        assert.include(text, `<string>${VPN_HELPER_PLIST.replace(/\.plist$/, "")}</string>`);
      }),
  );

  it.effect("#443/AC-1 puts the helper where the engine is found from it", () =>
    Effect.gen(function* () {
      // The helper derives Contents/Resources/vpn/openvpn from its own path in Contents/MacOS (#443).
      assert.strictEqual(
        VPN_HELPER_BUNDLE_PROGRAM.split("/").slice(0, 2).join("/"),
        "Contents/MacOS",
      );
      assert.strictEqual(OPENVPN_RESOURCE_PATH, "vpn/openvpn");
    }),
  );
});

it("maps each architecture to its own build output", () => {
  assert.strictEqual(vpnHelperDistDir("arm64"), "native/vpn-helper/dist/arm64");
  assert.strictEqual(vpnHelperDistDir("x64"), "native/vpn-helper/dist/x64");
});

it("keeps the stock signer away from the helper and the client, and from nothing else", () => {
  const macOs = "/x/Ahrena Code.app/Contents/MacOS";
  assert.strictEqual(vpnHelperSigningIdentifier(`${macOs}/${VPN_HELPER_BINARY}`), HELPER_ID);
  assert.strictEqual(vpnHelperSigningIdentifier(`${macOs}/${VPN_CLIENT_BINARY}`), CLIENT_ID);
  assert.isUndefined(vpnHelperSigningIdentifier(`${macOs}/Ahrena Code`));
  assert.isUndefined(vpnHelperSigningIdentifier(`/tmp/${VPN_CLIENT_BINARY}`));
});

it("reads identifier, cdhash, runtime flag and ad hoc signing from codesign output", () => {
  const parsed = parseCodesignDetails(details({ identifier: CLIENT_ID }));
  assert.deepStrictEqual(parsed, {
    identifier: CLIENT_ID,
    cdhash: CDHASH,
    runtime: true,
    adhoc: false,
  });
  assert.isFalse(parseCodesignDetails(details({ identifier: CLIENT_ID, runtime: false })).runtime);
  assert.isTrue(parseCodesignDetails(details({ identifier: CLIENT_ID, adhoc: true })).adhoc);
  assert.isUndefined(parseCodesignDetails("code object is not signed at all").identifier);
});

const stage = (options: {
  signed: boolean;
  arch?: "arm64" | "x64";
  platform?: "mac" | "linux";
  env?: Record<string, string>;
  inspect?: (file: string) => Effect.Effect<string>;
  skip?: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const arch = options.arch ?? "arm64";
    const root = yield* fs.makeTempDirectoryScoped();
    const built = `${root}/${vpnHelperDistDir(arch)}`;
    yield* fs.makeDirectory(built, { recursive: true });
    for (const name of [VPN_HELPER_BINARY, VPN_CLIENT_BINARY]) {
      if (name !== options.skip) yield* fs.writeFileString(`${built}/${name}`, name);
    }
    yield* fs.makeDirectory(`${root}/native/vpn-helper/launchd`, { recursive: true });
    yield* fs.writeFileString(`${root}/${VPN_HELPER_PLIST_SOURCE}`, "plist");
    const stageResourcesDir = `${root}/stage`;
    const exit = yield* stageVpnHelper({
      repoRoot: root,
      stageResourcesDir,
      platform: options.platform ?? "mac",
      arch,
      signed: options.signed,
      inspect: options.inspect ?? signedDetails,
    }).pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))),
      Effect.exit,
    );
    const read = (relative: string) =>
      fs.readFileString(`${stageResourcesDir}/vpn-helper/${relative}`).pipe(Effect.option);
    return {
      exit,
      helper: yield* read(`MacOS/${VPN_HELPER_BINARY}`),
      client: yield* read(`MacOS/${VPN_CLIENT_BINARY}`),
      plist: yield* read(`LaunchDaemons/${VPN_HELPER_PLIST}`),
      stageDirExists: yield* fs.exists(`${stageResourcesDir}/vpn-helper`),
    };
  }).pipe(Effect.scoped);

const pinned = { AHRENA_VPN_CLIENT_CDHASH: CDHASH };

it.layer(NodeServices.layer)("stageVpnHelper", (it) => {
  it.effect("#443/AC-1 stages both binaries under MacOS and the plist under LaunchDaemons", () =>
    Effect.gen(function* () {
      const result = yield* stage({ signed: true, env: pinned });
      assert.isTrue(Exit.isSuccess(result.exit));
      assert.strictEqual(result.helper._tag === "Some" && result.helper.value, VPN_HELPER_BINARY);
      assert.strictEqual(result.client._tag === "Some" && result.client.value, VPN_CLIENT_BINARY);
      assert.strictEqual(result.plist._tag === "Some" && result.plist.value, "plist");
    }),
  );

  it.effect("#443/AC-1 refuses to stage an unsigned binary in signed mode", () =>
    Effect.gen(function* () {
      const result = yield* stage({
        signed: true,
        env: pinned,
        inspect: () => Effect.succeed("code object is not signed at all"),
      });
      assert.isTrue(Exit.isFailure(result.exit));
      assert.include(String(result.exit), "VpnHelperSignatureError");
      assert.include(String(result.exit), "not signed");
      assert.isTrue(result.helper._tag === "None");
    }),
  );

  it.effect(
    "#443/AC-1 refuses an ad hoc signature, a missing hardened runtime and a wrong identifier",
    () =>
      Effect.gen(function* () {
        const idFor = (file: string) => (file.endsWith(VPN_CLIENT_BINARY) ? CLIENT_ID : HELPER_ID);
        const cases: ReadonlyArray<readonly [string, (file: string) => string]> = [
          ["ad hoc", (file) => details({ identifier: idFor(file), adhoc: true })],
          ["hardened runtime", (file) => details({ identifier: idFor(file), runtime: false })],
          ["identifier", () => details({ identifier: "com.example.other" })],
        ];
        for (const [reason, text] of cases) {
          const inspect = (file: string) => Effect.succeed(text(file));
          const result = yield* stage({ signed: true, env: pinned, inspect });
          assert.isTrue(Exit.isFailure(result.exit), reason);
          assert.include(String(result.exit), reason);
        }
      }),
  );

  it.effect(
    "#443/AC-1 refuses a client whose cdhash is not the one the helper was built to pin",
    () =>
      Effect.gen(function* () {
        const result = yield* stage({
          signed: true,
          env: { AHRENA_VPN_CLIENT_CDHASH: "b".repeat(40) },
        });
        assert.isTrue(Exit.isFailure(result.exit));
        assert.include(String(result.exit), "AHRENA_VPN_CLIENT_CDHASH");
      }),
  );

  it.effect("#443/AC-1 refuses to stage a signed build that has no client pin", () =>
    Effect.gen(function* () {
      const result = yield* stage({ signed: true });
      assert.isTrue(Exit.isFailure(result.exit));
      assert.include(String(result.exit), "AHRENA_VPN_CLIENT_CDHASH");
    }),
  );

  it.effect("#443/AC-1 refuses to package a release when the helper was not built", () =>
    Effect.gen(function* () {
      const result = yield* stage({
        signed: true,
        env: { ...pinned, AHRENA_REQUIRE_VPN_HELPER: "true" },
        skip: VPN_CLIENT_BINARY,
      });
      assert.isTrue(Exit.isFailure(result.exit));
      assert.include(String(result.exit), "VpnHelperMissingError");
      assert.include(String(result.exit), VPN_CLIENT_BINARY);
    }),
  );

  it.effect("stages nothing when the helper is absent and not required", () =>
    Effect.gen(function* () {
      const result = yield* stage({ signed: true, skip: VPN_CLIENT_BINARY });
      assert.isTrue(Exit.isSuccess(result.exit));
      assert.isTrue(result.helper._tag === "None");
    }),
  );

  it.effect("stages nothing off macOS", () =>
    Effect.gen(function* () {
      const result = yield* stage({
        signed: true,
        platform: "linux",
        env: { AHRENA_REQUIRE_VPN_HELPER: "true" },
      });
      assert.isTrue(Exit.isSuccess(result.exit));
      assert.isFalse(result.stageDirExists);
    }),
  );
});
