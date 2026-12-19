// oxlint-disable effecttsgo/node-builtin-import -- hashing the pinned source tarballs needs node:crypto.
// Pinned VPN engine (OpenVPN and session-manager-plugin) for macOS release builds.
// The recipe lives in native/vpn-engine; this module verifies its sources, stages the
// built binaries into the app and names the code-signing identifier of each one.

import * as NodeCrypto from "node:crypto";

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const VpnEngineArch = Schema.Literals(["arm64", "x64"]);
export type VpnEngineArch = typeof VpnEngineArch.Type;

const PinnedSource = Schema.Struct({
  version: Schema.String,
  url: Schema.String,
  sha256: Schema.String,
});
// The tarball is also covered by a detached signature (`<url>.asc`) from the pinned primary key.
const PinnedSignedSource = Schema.Struct({
  ...PinnedSource.fields,
  signingKeyFingerprint: Schema.String,
});
// Fetched by commit: the tag is only a label, the commit hash is what is verified.
const PinnedGitSource = Schema.Struct({
  version: Schema.String,
  repository: Schema.String,
  tag: Schema.String,
  commit: Schema.String,
});
const PinnedArchive = Schema.Struct({ url: Schema.String, sha256: Schema.String });
export const VpnEnginePins = Schema.Struct({
  minMacosVersion: Schema.String,
  openvpn: PinnedSignedSource,
  openssl: PinnedSource,
  ssmPlugin: PinnedGitSource,
  go: Schema.Struct({ version: Schema.String, arm64: PinnedArchive, x64: PinnedArchive }),
});
export type VpnEnginePins = typeof VpnEnginePins.Type;
const decodePins = Schema.decodeUnknownEffect(Schema.fromJsonString(VpnEnginePins));

export const VPN_ENGINE_RECIPE_DIR = "native/vpn-engine";
// Staged under the desktop resources, then copied next to the app's own resources.
export const VPN_ENGINE_STAGE_DIR = "vpn-engine";
export const OPENVPN_SIGNING_KEY_FILE = `${VPN_ENGINE_RECIPE_DIR}/keys/openvpn-release.asc`;
export const OPENVPN_RESOURCE_PATH = "vpn/openvpn";
export const SSM_PLUGIN_RESOURCE_PATH = "ssm/session-manager-plugin";

/** Code-signing identifier per packaged binary, keyed by its path under Contents/Resources. */
export const VPN_ENGINE_SIGNING_IDENTIFIERS: Readonly<Record<string, string>> = {
  [OPENVPN_RESOURCE_PATH]: "technology.ahrena.code.openvpn",
  [SSM_PLUGIN_RESOURCE_PATH]: "technology.ahrena.code.ssm-plugin",
};

export const MAC_VPN_ENGINE_EXTRA_RESOURCES = [
  { from: `apps/desktop/prod-resources/${VPN_ENGINE_STAGE_DIR}/vpn`, to: "vpn" },
  { from: `apps/desktop/prod-resources/${VPN_ENGINE_STAGE_DIR}/ssm`, to: "ssm" },
] as const;

// The staged copy would otherwise be packed into app.asar as well as into Resources.
export const VPN_ENGINE_FILE_EXCLUSIONS = [
  `!apps/desktop/prod-resources/${VPN_ENGINE_STAGE_DIR}`,
  `!apps/desktop/prod-resources/${VPN_ENGINE_STAGE_DIR}/**/*`,
] as const;

export class VpnEngineChecksumError extends Schema.TaggedError<VpnEngineChecksumError>()(
  "VpnEngineChecksumError",
  { file: Schema.String, expected: Schema.String, actual: Schema.String },
) {
  override get message(): string {
    return `Checksum mismatch for ${this.file}: expected ${this.expected}, got ${this.actual}. The pinned source in ${VPN_ENGINE_RECIPE_DIR}/pins.json changed or the download was tampered with.`;
  }
}

export class VpnEngineMissingError extends Schema.TaggedError<VpnEngineMissingError>()(
  "VpnEngineMissingError",
  { arch: VpnEngineArch, missing: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `The ${this.arch} VPN engine is not built (missing ${this.missing.join(", ")}). Run ${VPN_ENGINE_RECIPE_DIR}/build.sh --arch ${this.arch} first.`;
  }
}

export class VpnEngineDownloadError extends Schema.TaggedError<VpnEngineDownloadError>()(
  "VpnEngineDownloadError",
  { url: Schema.String, exitCode: Schema.Number },
) {
  override get message(): string {
    return `Downloading ${this.url} failed with exit code ${String(this.exitCode)}.`;
  }
}

export class VpnEngineSignatureError extends Schema.TaggedError<VpnEngineSignatureError>()(
  "VpnEngineSignatureError",
  { file: Schema.String, reason: Schema.String },
) {
  override get message(): string {
    return `Signature check failed for ${this.file}: ${this.reason}`;
  }
}

export class VpnEngineGitError extends Schema.TaggedError<VpnEngineGitError>()(
  "VpnEngineGitError",
  { repository: Schema.String, commit: Schema.String, step: Schema.String },
) {
  override get message(): string {
    return `Fetching ${this.repository} at commit ${this.commit} failed at "${this.step}".`;
  }
}

/** Where the recipe leaves the binaries of one architecture, relative to the repository root. */
export function vpnEngineDistDir(arch: VpnEngineArch): string {
  return `${VPN_ENGINE_RECIPE_DIR}/dist/${arch}`;
}

/** The identifier to sign `filePath` with when it is one of the engine binaries, else undefined. */
export function vpnEngineSigningIdentifier(filePath: string): string | undefined {
  for (const [resourcePath, identifier] of Object.entries(VPN_ENGINE_SIGNING_IDENTIFIERS)) {
    if (filePath.endsWith(`/Contents/Resources/${resourcePath}`)) return identifier;
  }
  return undefined;
}

export const readVpnEnginePins = Effect.fn("vpnEngine.readPins")(function* (repoRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs.readFileString(path.join(repoRoot, VPN_ENGINE_RECIPE_DIR, "pins.json"));
  return yield* decodePins(raw);
});

export const sha256OfFile = Effect.fn("vpnEngine.sha256OfFile")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(file);
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
});

/** Fails with VpnEngineChecksumError unless the file hashes to `expected`. */
export const verifySha256 = Effect.fn("vpnEngine.verifySha256")(function* (
  file: string,
  expected: string,
) {
  const actual = yield* sha256OfFile(file);
  if (actual !== expected.toLowerCase()) {
    return yield* new VpnEngineChecksumError({ file, expected, actual });
  }
});

/** Runs a command with inherited output and returns its exit code. */
const exitCodeOf = Effect.fn("vpnEngine.exitCodeOf")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    spawner
      .spawn(ChildProcess.make(command, [...args], { stdout: "inherit", stderr: "inherit" }))
      .pipe(Effect.flatMap((child) => child.exitCode)),
  ).pipe(Effect.map(Number));
});

const download = Effect.fn("vpnEngine.download")(function* (url: string, destination: string) {
  const exitCode = yield* exitCodeOf("curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--location",
    "--retry",
    "3",
    "--connect-timeout",
    "30",
    "--max-time",
    "900",
    "--output",
    destination,
    url,
  ]);
  if (exitCode !== 0) return yield* new VpnEngineDownloadError({ url, exitCode });
});

/** Downloads `url` to `destination` unless a file with the pinned hash is already there. */
export const fetchPinnedSource = Effect.fn("vpnEngine.fetchPinnedSource")(function* (input: {
  readonly url: string;
  readonly sha256: string;
  readonly destination: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const cached =
    (yield* fs.exists(input.destination)) &&
    (yield* sha256OfFile(input.destination)) === input.sha256;
  if (cached) return;
  yield* download(input.url, input.destination);
  yield* verifySha256(input.destination, input.sha256).pipe(
    Effect.tapError(() => fs.remove(input.destination, { force: true })),
  );
});

/** The primary key fingerprint of the first VALIDSIG line of `gpg --status-fd` output. */
export function primaryFingerprintFromStatus(status: string): string | undefined {
  // VALIDSIG <signing-key-fpr> <date> <ts> <expire> <ver> <rsvd> <algo> <hash> <class> <primary-fpr>
  for (const line of status.split("\n")) {
    if (!line.startsWith("[GNUPG:] VALIDSIG ")) continue;
    const primary = line.trim().split(" ")[11];
    return primary !== undefined && /^[0-9A-F]{40}$/.test(primary) ? primary : undefined;
  }
  return undefined;
}

/**
 * Fails unless `signature` is a good detached signature of `file` made by a key whose primary
 * fingerprint is `fingerprint`. The key is imported into a fresh keyring on every call.
 */
export const verifyDetachedSignature = Effect.fn("vpnEngine.verifySignature")(function* (input: {
  readonly file: string;
  readonly signature: string;
  readonly publicKeyFile: string;
  readonly fingerprint: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fail = (reason: string) => new VpnEngineSignatureError({ file: input.file, reason });
  const home = yield* fs.makeTempDirectoryScoped();
  const gpg = ["--homedir", home, "--batch", "--no-tty"];
  const imported = yield* exitCodeOf("gpg", [...gpg, "--import", input.publicKeyFile]);
  if (imported !== 0) return yield* fail(`gpg could not import ${input.publicKeyFile}`);
  const statusFile = path.join(home, "status.txt");
  const verified = yield* exitCodeOf("gpg", [
    ...gpg,
    "--status-file",
    statusFile,
    "--verify",
    input.signature,
    input.file,
  ]);
  if (verified !== 0) return yield* fail(`gpg rejected the signature (exit ${String(verified)})`);
  const signer = primaryFingerprintFromStatus(yield* fs.readFileString(statusFile));
  if (signer !== input.fingerprint.toUpperCase()) {
    return yield* fail(`signed by ${signer ?? "an unknown key"}, expected ${input.fingerprint}`);
  }
}, Effect.scoped);

/**
 * Writes the source tree of exactly `commit` to `destination` as a tar.gz under `prefix`.
 * Git names the objects by hash, so a fetch that does not return `commit` fails.
 */
export const fetchGitCommitArchive = Effect.fn("vpnEngine.fetchGitCommitArchive")(
  function* (input: {
    readonly repository: string;
    readonly commit: string;
    readonly prefix: string;
    readonly destination: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fail = (step: string) =>
      new VpnEngineGitError({ repository: input.repository, commit: input.commit, step });
    if (!/^[0-9a-f]{40}$/.test(input.commit)) return yield* fail("commit is not a full hash");
    const work = yield* fs.makeTempDirectoryScoped();
    const repo = path.join(work, "repo");
    const archive = path.join(work, "source.tar.gz");
    const steps: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
      ["init", ["init", "--quiet", repo]],
      [
        "fetch",
        [
          "-C",
          repo,
          "-c",
          "http.lowSpeedLimit=1000",
          "-c",
          "http.lowSpeedTime=60",
          "fetch",
          "--quiet",
          "--depth",
          "1",
          input.repository,
          input.commit,
        ],
      ],
      ["verify", ["-C", repo, "cat-file", "-e", `${input.commit}^{commit}`]],
      [
        "archive",
        [
          "-C",
          repo,
          "archive",
          "--format=tar.gz",
          `--prefix=${input.prefix}`,
          "--output",
          archive,
          input.commit,
        ],
      ],
    ];
    for (const [name, args] of steps) {
      if ((yield* exitCodeOf("git", args)) !== 0) return yield* fail(name);
    }
    yield* fs.copyFile(archive, input.destination);
  },
  Effect.scoped,
);

/** Downloads and verifies every pinned tarball for one architecture into `directory`. */
export const fetchVpnEngineSources = Effect.fn("vpnEngine.fetchSources")(function* (input: {
  readonly repoRoot: string;
  readonly arch: VpnEngineArch;
  readonly directory: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pins = yield* readVpnEnginePins(input.repoRoot);
  yield* fs.makeDirectory(input.directory, { recursive: true });
  const archives = [
    ["openvpn.tar.gz", pins.openvpn],
    ["openssl.tar.gz", pins.openssl],
    ["go.tar.gz", pins.go[input.arch]],
  ] as const;
  for (const [name, pin] of archives) {
    yield* fetchPinnedSource({ ...pin, destination: path.join(input.directory, name) });
  }
  // The signature is checked on every run, cached tarball or not.
  const openvpn = path.join(input.directory, "openvpn.tar.gz");
  yield* download(`${pins.openvpn.url}.asc`, `${openvpn}.asc`);
  yield* verifyDetachedSignature({
    file: openvpn,
    signature: `${openvpn}.asc`,
    publicKeyFile: path.join(input.repoRoot, OPENVPN_SIGNING_KEY_FILE),
    fingerprint: pins.openvpn.signingKeyFingerprint,
  });
  // Always rebuilt from the pinned commit, so it is never trusted from a cache.
  yield* fetchGitCommitArchive({
    repository: pins.ssmPlugin.repository,
    commit: pins.ssmPlugin.commit,
    prefix: `session-manager-plugin-${pins.ssmPlugin.version}/`,
    destination: path.join(input.directory, "ssm-plugin.tar.gz"),
  });
});

/**
 * Copies the built engine of `arch` into the staged desktop resources. The engine is built by
 * the recipe beforehand (release workflow); builds that do not need it leave empty directories.
 */
export const stageVpnEngine = Effect.fn("vpnEngine.stage")(function* (input: {
  readonly repoRoot: string;
  readonly stageResourcesDir: string;
  readonly platform: "mac" | "linux" | "win";
  readonly arch: VpnEngineArch;
}) {
  if (input.platform !== "mac") return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const required = yield* Config.Boolean("AHRENA_REQUIRE_VPN_ENGINE").pipe(
    Config.withDefault(false),
  );
  const distDir = path.join(input.repoRoot, vpnEngineDistDir(input.arch));
  const stageDir = path.join(input.stageResourcesDir, VPN_ENGINE_STAGE_DIR);
  const missing: string[] = [];
  for (const resourcePath of Object.keys(VPN_ENGINE_SIGNING_IDENTIFIERS)) {
    yield* fs.makeDirectory(path.join(stageDir, path.dirname(resourcePath)), { recursive: true });
    const built = path.join(distDir, resourcePath);
    if (!(yield* fs.exists(built))) {
      missing.push(resourcePath);
      continue;
    }
    const staged = path.join(stageDir, resourcePath);
    yield* fs.copyFile(built, staged);
    yield* fs.chmod(staged, 0o755);
  }
  if (required && missing.length > 0) {
    return yield* new VpnEngineMissingError({ arch: input.arch, missing });
  }
});
