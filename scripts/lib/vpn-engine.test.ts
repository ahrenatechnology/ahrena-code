// @effect-diagnostics nodeBuiltinImport:off - the tests hash fixture bytes with node:crypto.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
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
  OPENVPN_SIGNING_KEY_FILE,
  OPENVPN_RESOURCE_PATH,
  fetchGitCommitArchive,
  fetchPinnedSource,
  primaryFingerprintFromStatus,
  readVpnEnginePins,
  stageVpnEngine,
  verifyDetachedSignature,
  verifySha256,
  vpnEngineDistDir,
  vpnEngineSigningIdentifier,
} from "./vpn-engine.ts";

const hasGpg = NodeChildProcess.spawnSync("gpg", ["--version"]).status === 0;

/** A throwaway signing key in its own GnuPG home; the public half is exported next to it. */
const makeSigningKey = (dir: string) => {
  const home = `${dir}/gnupg`;
  NodeChildProcess.execFileSync("mkdir", ["-m", "700", home]);
  NodeChildProcess.execFileSync("gpg", [
    "--homedir",
    home,
    "--batch",
    "--passphrase",
    "",
    "--quick-generate-key",
    "Test Signer <signer@example.com>",
    "ed25519",
    "sign",
    "never",
  ]);
  const publicKeyFile = `${dir}/signer.asc`;
  NodeChildProcess.execFileSync("gpg", [
    "--homedir",
    home,
    "--batch",
    "--armor",
    "--output",
    publicKeyFile,
    "--export",
  ]);
  const listing = NodeChildProcess.execFileSync(
    "gpg",
    ["--homedir", home, "--batch", "--with-colons", "--list-keys"],
    {
      encoding: "utf8",
    },
  );
  const fingerprint =
    listing
      .split("\n")
      .find((line) => line.startsWith("fpr:"))
      ?.split(":")[9] ?? "";
  return { home, publicKeyFile, fingerprint };
};

it("#440/AC-2 reads the signing key's primary fingerprint from gpg status output", () => {
  const status = [
    "[GNUPG:] NEWSIG",
    "[GNUPG:] GOODSIG 822F6DF096D04874 OpenVPN",
    "[GNUPG:] VALIDSIG 33DA8C9EAE0EAE8C73172C10822F6DF096D04874 2026-12-16 1797450319 0 4 0 1 10 00 F554A3687412CFFEBDEFE0A312F5F7B42F2B01E7",
  ].join("\n");
  assert.strictEqual(
    primaryFingerprintFromStatus(status),
    "F554A3687412CFFEBDEFE0A312F5F7B42F2B01E7",
  );
  assert.isUndefined(primaryFingerprintFromStatus("[GNUPG:] ERRSIG 822F6DF096D04874 1 10 00"));
  assert.isUndefined(primaryFingerprintFromStatus("[GNUPG:] BADSIG 822F6DF096D04874 x"));
});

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
        pins.go.arm64.sha256,
        pins.go.x64.sha256,
      ]) {
        assert.match(hash, hex);
      }
      assert.match(pins.openvpn.version, /^2\.6\.\d+$/);
      assert.match(pins.openssl.version, /^3\.\d+\.\d+$/);
      assert.include(pins.openvpn.url, pins.openvpn.version);
      assert.strictEqual(pins.ssmPlugin.tag, pins.ssmPlugin.version);
      assert.include(pins.go.arm64.url, "darwin-arm64");
      assert.include(pins.go.x64.url, "darwin-amd64");
    }),
  );

  it.effect(
    "#440/AC-2 pins session-manager-plugin by a full commit hash and OpenVPN by a signing key",
    () =>
      Effect.gen(function* () {
        const pins = yield* readVpnEnginePins(REPO_ROOT);
        assert.match(pins.ssmPlugin.commit, /^[0-9a-f]{40}$/);
        assert.match(pins.openvpn.signingKeyFingerprint, /^[0-9A-F]{40}$/);
      }),
  );

  it.effect.skipIf(!hasGpg)("#440/AC-2 the committed OpenVPN key is the pinned fingerprint", () =>
    Effect.gen(function* () {
      const pins = yield* readVpnEnginePins(REPO_ROOT);
      const listing = NodeChildProcess.execFileSync(
        "gpg",
        ["--batch", "--show-keys", "--with-colons", `${REPO_ROOT}${OPENVPN_SIGNING_KEY_FILE}`],
        { encoding: "utf8" },
      );
      const primary = listing.split("\n").find((line) => line.startsWith("fpr:"));
      assert.strictEqual(primary?.split(":")[9], pins.openvpn.signingKeyFingerprint);
    }),
  );

  it.effect(
    "#440/AC-2 a signature check passes for the pinned key only",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const key = makeSigningKey(dir);
        yield* fs.writeFileString(`${dir}/openvpn.tar.gz`, "release bytes");
        NodeChildProcess.execFileSync("gpg", [
          "--homedir",
          key.home,
          "--batch",
          "--armor",
          "--detach-sign",
          "--output",
          `${dir}/openvpn.tar.gz.asc`,
          `${dir}/openvpn.tar.gz`,
        ]);
        const check = (fingerprint: string, file = `${dir}/openvpn.tar.gz`) =>
          failureOf(
            verifyDetachedSignature({
              file,
              signature: `${dir}/openvpn.tar.gz.asc`,
              publicKeyFile: key.publicKeyFile,
              fingerprint,
            }),
          );
        assert.isUndefined(yield* check(key.fingerprint));
        assert.include((yield* check("A".repeat(40))) ?? "", "VpnEngineSignatureError");
        yield* fs.writeFileString(`${dir}/tampered.tar.gz`, "other bytes");
        assert.include(
          (yield* check(key.fingerprint, `${dir}/tampered.tar.gz`)) ?? "",
          "VpnEngineSignatureError",
        );
      }).pipe(Effect.scoped),
    { skip: !hasGpg },
  );

  it.effect(
    "#440/AC-2 fetches session-manager-plugin by commit and rejects an unknown commit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const repo = `${dir}/repo`;
        yield* fs.makeDirectory(repo);
        yield* fs.writeFileString(`${repo}/main.go`, "package main");
        const git = (...args: string[]) =>
          NodeChildProcess.execFileSync(
            "git",
            ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
            {
              encoding: "utf8",
            },
          ).trim();
        git("init", "-q");
        git("add", ".");
        git("commit", "-q", "-m", "init");
        const commit = git("rev-parse", "HEAD");
        const destination = `${dir}/ssm-plugin.tar.gz`;
        yield* fetchGitCommitArchive({
          repository: repo,
          commit,
          prefix: "plugin-1/",
          destination,
        });
        assert.include(
          NodeChildProcess.execFileSync("tar", ["-tzf", destination], { encoding: "utf8" }),
          "plugin-1/main.go",
        );
        const failure = yield* failureOf(
          fetchGitCommitArchive({
            repository: repo,
            commit: "0".repeat(40),
            prefix: "plugin-1/",
            destination: `${dir}/other.tar.gz`,
          }),
        );
        assert.include(failure ?? "", "VpnEngineGitError");
        assert.isFalse(yield* fs.exists(`${dir}/other.tar.gz`));
      }).pipe(Effect.scoped),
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

// verify-binary.sh runs on the macOS runner; locally it is exercised with ad hoc signatures.
it.layer(NodeServices.layer)("verify-binary.sh", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
    "#440/AC-1 verify-binary.sh rejects entitlements, a wrong identifier and a wrong cdhash",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const sign = (name: string, entitlements?: string) => {
          const binary = `${dir}/${name}`;
          NodeChildProcess.execFileSync("cp", ["/usr/bin/true", binary]);
          const args = [
            "--force",
            "--sign",
            "-",
            "--options",
            "runtime",
            "--identifier",
            "technology.ahrena.code.openvpn",
          ];
          if (entitlements !== undefined) args.push("--entitlements", entitlements);
          NodeChildProcess.execFileSync("codesign", [...args, binary], { stdio: "ignore" });
          const details = NodeChildProcess.spawnSync("codesign", ["-dvvv", binary], {
            encoding: "utf8",
          }).stderr;
          return { binary, cdhash: /^CDHash=(.*)$/m.exec(details)?.[1] ?? "" };
        };
        const plist = `${dir}/e.plist`;
        yield* fs.writeFileString(
          plist,
          '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>',
        );
        const verify = (binary: string, identifier: string, cdhash: string) =>
          NodeChildProcess.spawnSync(
            `${REPO_ROOT}native/vpn-engine/verify-binary.sh`,
            [binary, identifier, cdhash],
            {
              encoding: "utf8",
            },
          );
        const plain = sign("plain");
        const entitled = sign("entitled", plist);
        const id = "technology.ahrena.code.openvpn";
        assert.strictEqual(verify(plain.binary, id, plain.cdhash).status, 0);
        assert.include(verify(entitled.binary, id, entitled.cdhash).stderr, "carries entitlements");
        assert.include(
          verify(plain.binary, "technology.ahrena.code.other", plain.cdhash).stderr,
          "is not signed as",
        );
        assert.include(verify(plain.binary, id, "0".repeat(40)).stderr, "cdhash that differs");
      }).pipe(Effect.scoped),
  );
});

// The engine crosses from the unsigned build job to the signing job as one tar plus its hash.
it.layer(NodeServices.layer)("engine-archive.sh", (it) => {
  const script = `${REPO_ROOT}native/vpn-engine/engine-archive.sh`;
  const run = (...args: string[]) => NodeChildProcess.spawnSync(script, args, { encoding: "utf8" });

  const makeDist = (dir: string) => {
    NodeChildProcess.execFileSync("mkdir", ["-p", `${dir}/dist/vpn`, `${dir}/dist/ssm`]);
    NodeChildProcess.execFileSync("sh", [
      "-c",
      `printf openvpn > ${dir}/dist/vpn/openvpn && printf plugin > ${dir}/dist/ssm/session-manager-plugin && chmod 755 ${dir}/dist/vpn/openvpn ${dir}/dist/ssm/session-manager-plugin`,
    ]);
  };

  it.effect("#440/AC-2 unpacks an archive whose hash matches and keeps the executable bit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      makeDist(dir);
      const packed = run("pack", `${dir}/dist`, `${dir}/engine.tar`);
      assert.strictEqual(packed.status, 0);
      const hash = packed.stdout.trim();
      assert.match(hash, /^[0-9a-f]{64}$/);
      const unpacked = run("unpack", `${dir}/engine.tar`, hash, `${dir}/out`);
      assert.strictEqual(unpacked.status, 0);
      assert.strictEqual(yield* fs.readFileString(`${dir}/out/vpn/openvpn`), "openvpn");
      assert.isTrue((NodeFS.statSync(`${dir}/out/vpn/openvpn`).mode & 0o111) !== 0);
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 refuses an archive whose hash differs and extracts nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      makeDist(dir);
      run("pack", `${dir}/dist`, `${dir}/engine.tar`);
      const result = run("unpack", `${dir}/engine.tar`, "0".repeat(64), `${dir}/out`);
      assert.notStrictEqual(result.status, 0);
      assert.include(result.stderr, "hash");
      assert.isFalse(yield* fs.exists(`${dir}/out`));
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 refuses a hardlink that reuses an allowed name", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      makeDist(dir);
      NodeChildProcess.execFileSync("sh", [
        "-c",
        `rm ${dir}/dist/ssm/session-manager-plugin && ln ${dir}/dist/vpn/openvpn ${dir}/dist/ssm/session-manager-plugin && tar -C ${dir}/dist -cf ${dir}/hard.tar vpn ssm`,
      ]);
      const hash = NodeCrypto.createHash("sha256")
        .update(NodeFS.readFileSync(`${dir}/hard.tar`))
        .digest("hex");
      const result = run("unpack", `${dir}/hard.tar`, hash, `${dir}/out`);
      assert.notStrictEqual(result.status, 0);
      assert.include(result.stderr, "unexpected");
      assert.isFalse(yield* fs.exists(`${dir}/out`));
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 refuses an mtree archive that names a file on the signing machine", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(`${dir}/secret`, "key material");
      // bsdtar auto-detects mtree, and `contents=` copies a file from the extracting machine.
      yield* fs.writeFileString(
        `${dir}/engine.mtree`,
        `#mtree\n./vpn type=dir\n./vpn/openvpn type=file contents=${dir}/secret\n`,
      );
      const hash = NodeCrypto.createHash("sha256")
        .update(NodeFS.readFileSync(`${dir}/engine.mtree`))
        .digest("hex");
      const result = run("unpack", `${dir}/engine.mtree`, hash, `${dir}/out`);
      assert.notStrictEqual(result.status, 0);
      assert.include(result.stderr, "ustar");
      assert.isFalse(yield* fs.exists(`${dir}/out`));
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 refuses a compressed archive", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      makeDist(dir);
      NodeChildProcess.execFileSync("tar", [
        "-C",
        `${dir}/dist`,
        "-czf",
        `${dir}/engine.tgz`,
        "vpn",
        "ssm",
      ]);
      const hash = NodeCrypto.createHash("sha256")
        .update(NodeFS.readFileSync(`${dir}/engine.tgz`))
        .digest("hex");
      const result = run("unpack", `${dir}/engine.tgz`, hash, `${dir}/out`);
      assert.notStrictEqual(result.status, 0);
      assert.include(result.stderr, "ustar");
      assert.isFalse(yield* fs.exists(`${dir}/out`));
    }).pipe(Effect.scoped),
  );

  it.effect("#440/AC-2 refuses entries other than the two binaries, and links", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      makeDist(dir);
      NodeChildProcess.execFileSync("sh", [
        "-c",
        `printf x > ${dir}/dist/extra.sh && tar -C ${dir}/dist -cf ${dir}/extra.tar vpn ssm extra.sh && rm ${dir}/dist/extra.sh && ln -s /etc/passwd ${dir}/dist/vpn/link && tar -C ${dir}/dist -cf ${dir}/link.tar vpn ssm`,
      ]);
      for (const name of ["extra", "link"]) {
        const hash = NodeCrypto.createHash("sha256")
          .update(NodeFS.readFileSync(`${dir}/${name}.tar`))
          .digest("hex");
        const result = run("unpack", `${dir}/${name}.tar`, hash, `${dir}/out-${name}`);
        assert.notStrictEqual(result.status, 0, name);
        assert.include(result.stderr, "unexpected", name);
        assert.isFalse(yield* fs.exists(`${dir}/out-${name}`), name);
      }
    }).pipe(Effect.scoped),
  );
});
