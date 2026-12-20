// The VPN helper (a launchd daemon) and its client, packaged into the macOS app.
// native/vpn-helper/build-release.sh builds and signs them.
// This module stages them into Contents/MacOS and Contents/Library/LaunchDaemons and refuses what was not signed.

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { VpnEngineArch } from "./vpn-engine.ts";

export const VPN_HELPER_RECIPE_DIR = "native/vpn-helper";
// Staged under the desktop resources, then copied into the app's Contents by electron-builder.
export const VPN_HELPER_STAGE_DIR = "vpn-helper";
export const VPN_HELPER_BINARY = "ahrena-vpn-helper";
export const VPN_CLIENT_BINARY = "vpn-helper-client";
export const VPN_HELPER_LABEL = "technology.ahrena.code.vpn-helper";
export const VPN_HELPER_PLIST = `${VPN_HELPER_LABEL}.plist`;
export const VPN_HELPER_PLIST_SOURCE = `${VPN_HELPER_RECIPE_DIR}/launchd/${VPN_HELPER_PLIST}`;
// What the plist's BundleProgram must say: the helper's place in the app, relative to the bundle.
export const VPN_HELPER_BUNDLE_PROGRAM = `Contents/MacOS/${VPN_HELPER_BINARY}`;

/** Code-signing identifier per packaged binary, keyed by its file name under Contents/MacOS. */
export const VPN_HELPER_SIGNING_IDENTIFIERS: Readonly<Record<string, string>> = {
  [VPN_HELPER_BINARY]: "technology.ahrena.code.vpn-helper",
  [VPN_CLIENT_BINARY]: "technology.ahrena.code.vpn-client",
};

export const MAC_VPN_HELPER_EXTRA_FILES = [
  { from: `apps/desktop/prod-resources/${VPN_HELPER_STAGE_DIR}/MacOS`, to: "MacOS" },
  {
    from: `apps/desktop/prod-resources/${VPN_HELPER_STAGE_DIR}/LaunchDaemons`,
    to: "Library/LaunchDaemons",
  },
] as const;

// The staged copy would otherwise be packed into app.asar as well as into Contents.
export const VPN_HELPER_FILE_EXCLUSIONS = [
  `!apps/desktop/prod-resources/${VPN_HELPER_STAGE_DIR}`,
  `!apps/desktop/prod-resources/${VPN_HELPER_STAGE_DIR}/**/*`,
] as const;

export class VpnHelperMissingError extends Schema.TaggedError<VpnHelperMissingError>()(
  "VpnHelperMissingError",
  { arch: Schema.Literals(["arm64", "x64"]), missing: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `The ${this.arch} VPN helper is not built (missing ${this.missing.join(", ")}). Build and sign it with ${VPN_HELPER_RECIPE_DIR}/build-release.sh (build-client, sign-client, build-helper, sign-helper) for ${this.arch} first.`;
  }
}

export class VpnHelperSignatureError extends Schema.TaggedError<VpnHelperSignatureError>()(
  "VpnHelperSignatureError",
  { file: Schema.String, reason: Schema.String },
) {
  override get message(): string {
    return `Not staging ${this.file}: ${this.reason}`;
  }
}

/** Where the recipe leaves the binaries of one architecture, relative to the repository root. */
export function vpnHelperDistDir(arch: VpnEngineArch): string {
  return `${VPN_HELPER_RECIPE_DIR}/dist/${arch}`;
}

/** The identifier to sign `filePath` with when it is the helper or its client, else undefined. */
export function vpnHelperSigningIdentifier(filePath: string): string | undefined {
  for (const [name, identifier] of Object.entries(VPN_HELPER_SIGNING_IDENTIFIERS)) {
    if (filePath.endsWith(`/Contents/MacOS/${name}`)) return identifier;
  }
  return undefined;
}

/** The BundleProgram value of a launchd plist, or undefined when it has none. */
export function bundleProgramOf(plist: string): string | undefined {
  return /<key>BundleProgram<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1];
}

export interface CodesignDetails {
  readonly identifier: string | undefined;
  readonly cdhash: string | undefined;
  readonly runtime: boolean;
  readonly adhoc: boolean;
}

/** Reads the output of `codesign -dvvv`. Output of an unsigned file has no identifier. */
export function parseCodesignDetails(text: string): CodesignDetails {
  const field = (name: string) => new RegExp(`^${name}=(.+)$`, "m").exec(text)?.[1];
  return {
    identifier: field("Identifier"),
    cdhash: field("CDHash"),
    runtime: /flags=0x[0-9a-f]+\([^)]*runtime/.test(text),
    adhoc: field("Signature") === "adhoc",
  };
}

/** The text `codesign -dvvv` prints for a file; empty when codesign cannot read a signature. */
export const readCodesignDetails = Effect.fn("vpnHelper.readCodesignDetails")(function* (
  file: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make("codesign", ["-dvvv", file], { stdout: "pipe", stderr: "pipe" }),
      );
      // codesign writes what it found to stderr.
      const [text] = yield* Effect.all(
        [
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.stdout.pipe(Stream.runDrain),
        ],
        { concurrency: "unbounded" },
      );
      yield* child.exitCode;
      return text;
    }),
  ).pipe(Effect.orElseSucceed(() => ""));
});

type Inspect = (
  file: string,
) => Effect.Effect<string, never, ChildProcessSpawner.ChildProcessSpawner>;

const signatureProblem = (found: CodesignDetails, identifier: string): string | undefined => {
  if (found.identifier === undefined) return "it is not signed";
  if (found.adhoc) return "it has an ad hoc signature, not a Developer ID one";
  if (found.identifier !== identifier)
    return `its identifier is ${found.identifier}, not ${identifier}`;
  if (!found.runtime) return "it lacks the hardened runtime";
  return undefined;
};

const copyExecutable = Effect.fn("vpnHelper.copyExecutable")(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.copyFile(from, to);
  yield* fs.chmod(to, 0o755);
});

/** Fails unless `file` is signed as `identifier` with the hardened runtime; returns its cdhash. */
const requireSigned = Effect.fn("vpnHelper.requireSigned")(function* (input: {
  readonly file: string;
  readonly identifier: string;
  readonly inspect: Inspect;
}) {
  const found = parseCodesignDetails(yield* input.inspect(input.file));
  const problem = signatureProblem(found, input.identifier);
  if (problem !== undefined) {
    return yield* new VpnHelperSignatureError({ file: input.file, reason: problem });
  }
  return found.cdhash;
});

/** Checks the signed binaries and returns the cdhash of the client, which the helper pins. */
const checkSignedBinaries = Effect.fn("vpnHelper.checkSigned")(function* (input: {
  readonly distDir: string;
  readonly inspect: Inspect;
}) {
  const path = yield* Path.Path;
  const pin = yield* Config.String("AHRENA_VPN_CLIENT_CDHASH").pipe(Config.option);
  const expected = Option.map(pin, (value) => value.trim().toLowerCase());
  if (Option.isNone(expected) || expected.value === "") {
    return yield* new VpnHelperSignatureError({
      file: VPN_CLIENT_BINARY,
      reason: "AHRENA_VPN_CLIENT_CDHASH is not set, so the helper's client pin cannot be checked",
    });
  }
  for (const [name, identifier] of Object.entries(VPN_HELPER_SIGNING_IDENTIFIERS)) {
    const file = path.join(input.distDir, name);
    const cdhash = yield* requireSigned({ file, identifier, inspect: input.inspect });
    if (name === VPN_CLIENT_BINARY && cdhash?.toLowerCase() !== expected.value) {
      return yield* new VpnHelperSignatureError({
        file,
        reason: "its cdhash is not AHRENA_VPN_CLIENT_CDHASH, the one the helper was built to pin",
      });
    }
  }
});

/**
 * Copies the built helper, its client and the launchd plist of `arch` into the staged desktop
 * resources. With `signed`, each binary must already be signed by build-release.sh, and the
 * client's cdhash must be the one the helper was built to pin (AHRENA_VPN_CLIENT_CDHASH).
 * A release sets AHRENA_REQUIRE_VPN_HELPER, which turns a helper that was not built into a failure.
 */
export const stageVpnHelper = Effect.fn("vpnHelper.stage")(function* (input: {
  readonly repoRoot: string;
  readonly stageResourcesDir: string;
  readonly platform: "mac" | "linux" | "win";
  readonly arch: VpnEngineArch;
  readonly signed: boolean;
  readonly inspect?: Inspect;
}) {
  if (input.platform !== "mac") return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const required = yield* Config.Boolean("AHRENA_REQUIRE_VPN_HELPER").pipe(
    Config.withDefault(false),
  );
  const distDir = path.join(input.repoRoot, vpnHelperDistDir(input.arch));
  const stageDir = path.join(input.stageResourcesDir, VPN_HELPER_STAGE_DIR);
  // Builds that do not need the helper leave empty directories, which electron-builder copies as nothing.
  yield* fs.makeDirectory(path.join(stageDir, "MacOS"), { recursive: true });
  yield* fs.makeDirectory(path.join(stageDir, "LaunchDaemons"), { recursive: true });
  const names = Object.keys(VPN_HELPER_SIGNING_IDENTIFIERS);
  const built = yield* Effect.filter(names, (name) => fs.exists(path.join(distDir, name)));
  if (built.length < names.length) {
    const missing = names.filter((name) => !built.includes(name));
    if (required) return yield* new VpnHelperMissingError({ arch: input.arch, missing });
    return;
  }
  if (input.signed) {
    yield* checkSignedBinaries({ distDir, inspect: input.inspect ?? readCodesignDetails });
  }
  for (const name of names) {
    yield* copyExecutable(path.join(distDir, name), path.join(stageDir, "MacOS", name));
  }
  yield* fs.copyFile(
    path.join(input.repoRoot, VPN_HELPER_PLIST_SOURCE),
    path.join(stageDir, "LaunchDaemons", VPN_HELPER_PLIST),
  );
});
