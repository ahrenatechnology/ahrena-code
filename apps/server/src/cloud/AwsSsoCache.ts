// oxlint-disable effecttsgo/node-builtin-import -- `node:crypto` names the CLI's cache file the way the CLI does: sha1 of a string.
import * as NodeCrypto from "node:crypto";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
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
  readonly exists: boolean;
  readonly expiresAt: string | null;
  /** The CLI can renew the token by itself: the file holds a refresh token and a live registration. */
  readonly refreshable: boolean;
}

const CacheFields = Schema.Struct({
  expiresAt: Schema.optionalKey(Schema.Unknown),
  refreshToken: Schema.optionalKey(Schema.Unknown),
  clientId: Schema.optionalKey(Schema.Unknown),
  clientSecret: Schema.optionalKey(Schema.Unknown),
  registrationExpiresAt: Schema.optionalKey(Schema.Unknown),
});
const decodeCacheFields = Schema.decodeUnknownOption(Schema.fromJsonString(CacheFields));

/** The file the CLI v2 keeps a session's token in: the sha1 of its name, or of the start URL for a legacy profile. */
export const ssoCacheFileName = (key: SsoCacheKey): string => {
  const hashed = key.kind === "sso-session" ? key.name : (key.startUrl ?? key.name);
  return `${NodeCrypto.createHash("sha1").update(hashed, "utf8").digest("hex")}.json`;
};

/** The CLI writes `2026-01-01T00:00:00Z`, and sometimes `UTC` in place of the `Z`. */
const msOf = (raw: unknown): number =>
  typeof raw === "string" ? Date.parse(raw.replace(/UTC$/, "Z")) : Number.NaN;

const isoOf = (raw: unknown): string | null => {
  const ms = msOf(raw);
  return Number.isFinite(ms) ? DateTime.formatIso(DateTime.makeUnsafe(ms)) : null;
};

const isPresent = (value: unknown): boolean => typeof value === "string" && value !== "";

const NOTHING_KNOWN = { expiresAt: null, refreshable: false } as const;

/**
 * Reads the one file the CLI names for the session and returns whether it exists, its `expiresAt`
 * and whether the CLI can refresh it, the check the CLI itself makes. The access token, the refresh
 * token and the client secret in the same file are only tested for presence: they are never
 * returned, stored or logged. Any failure reads as "nothing known".
 */
export const readSsoCache = Effect.fn("AwsSsoCache.read")(function* (
  homeDirectory: string,
  key: SsoCacheKey,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(homeDirectory, ".aws", "sso", "cache", ssoCacheFileName(key));
  const info = yield* fileSystem.stat(file).pipe(Effect.option);
  if (Option.isNone(info)) return { exists: false, ...NOTHING_KNOWN } satisfies SsoCacheReading;
  if (ByteSize.toNumberUnsafe(info.value.size) > MAX_CACHE_BYTES) {
    return { exists: true, ...NOTHING_KNOWN } satisfies SsoCacheReading;
  }
  const body = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
  const decoded = decodeCacheFields(body);
  if (Option.isNone(decoded)) return { exists: true, ...NOTHING_KNOWN } satisfies SsoCacheReading;
  const fields = decoded.value;
  const nowMs = yield* Clock.currentTimeMillis;
  return {
    exists: true,
    expiresAt: isoOf(fields.expiresAt),
    refreshable:
      isPresent(fields.refreshToken) &&
      isPresent(fields.clientId) &&
      isPresent(fields.clientSecret) &&
      msOf(fields.registrationExpiresAt) > nowMs,
  } satisfies SsoCacheReading;
});
