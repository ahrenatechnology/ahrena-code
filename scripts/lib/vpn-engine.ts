// @effect-diagnostics nodeBuiltinImport:off - hashing the pinned source tarballs needs node:crypto.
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
const PinnedArchive = Schema.Struct({ url: Schema.String, sha256: Schema.String });
export const VpnEnginePins = Schema.Struct({
  minMacosVersion: Schema.String,
  openvpn: PinnedSource,
  openssl: PinnedSource,
  ssmPlugin: PinnedSource,
  go: Schema.Struct({ version: Schema.String, arm64: PinnedArchive, x64: PinnedArchive }),
});
export type VpnEnginePins = typeof VpnEnginePins.Type;
const decodePins = Schema.decodeUnknownEffect(Schema.fromJsonString(VpnEnginePins));

export const VPN_ENGINE_RECIPE_DIR = "native/vpn-engine";
// Staged under the desktop resources, then copied next to the app's own resources.
export const VPN_ENGINE_STAGE_DIR = "vpn-engine";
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
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* Effect.scoped(
    spawner
      .spawn(
        ChildProcess.make(
          "curl",
          [
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--retry",
            "3",
            "--output",
            input.destination,
            input.url,
          ],
          { stdout: "inherit", stderr: "inherit" },
        ),
      )
      .pipe(Effect.flatMap((child) => child.exitCode)),
  ).pipe(Effect.map(Number));
  if (exitCode !== 0) return yield* new VpnEngineDownloadError({ url: input.url, exitCode });
  yield* verifySha256(input.destination, input.sha256).pipe(
    Effect.tapError(() => fs.remove(input.destination, { force: true })),
  );
});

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
    ["ssm-plugin.tar.gz", pins.ssmPlugin],
    ["go.tar.gz", pins.go[input.arch]],
  ] as const;
  for (const [name, pin] of archives) {
    yield* fetchPinnedSource({ ...pin, destination: path.join(input.directory, name) });
  }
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
