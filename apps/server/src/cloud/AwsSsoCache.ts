// oxlint-disable effecttsgo/node-builtin-import -- `node:crypto` names the CLI's cache file the way the CLI does: sha1 of a string.
import * as NodeCrypto from "node:crypto";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const MAX_CACHE_BYTES = 64 * 1024;

export interface SsoCacheKey {
  readonly kind: "sso-session" | "legacy";
  readonly name: string;
  /** The profile's start URL; a legacy profile's cache file is named after it. */
  readonly startUrl: string | null;
}

export interface SsoCacheReading {
  /** A cache file for the session is there: the CLI signed in on this machine at least once. */
  readonly exists: boolean;
  readonly expiresAt: string | null;
}

const ExpiresAtOnly = Schema.Struct({ expiresAt: Schema.String });
const decodeExpiresAt = Schema.decodeUnknownOption(Schema.fromJsonString(ExpiresAtOnly));

/** The file the CLI v2 keeps a session's token in: the sha1 of its name, or of the start URL for a legacy profile. */
export const ssoCacheFileName = (key: SsoCacheKey): string => {
  const hashed = key.kind === "sso-session" ? key.name : (key.startUrl ?? key.name);
  return `${NodeCrypto.createHash("sha1").update(hashed, "utf8").digest("hex")}.json`;
};

/** The CLI writes `2026-01-01T00:00:00Z`, and sometimes `UTC` in place of the `Z`. */
const isoOf = (raw: string): string | null => {
  const ms = Date.parse(raw.replace(/UTC$/, "Z"));
  return Number.isFinite(ms) ? DateTime.formatIso(DateTime.makeUnsafe(ms)) : null;
};

/**
 * Reads the one file the CLI names for the session and returns whether it exists and its
 * `expiresAt`. The access token, the refresh token and the client secret in the same file are
 * dropped by the decoder: they are never returned, stored or logged. Any failure reads as
 * "nothing known".
 */
export const readSsoCache = Effect.fn("AwsSsoCache.read")(function* (
  homeDirectory: string,
  key: SsoCacheKey,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(homeDirectory, ".aws", "sso", "cache", ssoCacheFileName(key));
  const info = yield* fileSystem.stat(file).pipe(Effect.option);
  if (Option.isNone(info)) return { exists: false, expiresAt: null } satisfies SsoCacheReading;
  if (ByteSize.toNumberUnsafe(info.value.size) > MAX_CACHE_BYTES) {
    return { exists: true, expiresAt: null } satisfies SsoCacheReading;
  }
  const body = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
  const decoded = decodeExpiresAt(body);
  return {
    exists: true,
    expiresAt: Option.isSome(decoded) ? isoOf(decoded.value.expiresAt) : null,
  } satisfies SsoCacheReading;
});
