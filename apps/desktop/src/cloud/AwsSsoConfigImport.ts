import { DesktopAwsImportableSession, DesktopAwsProfile } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const MAX_SESSIONS = 32;
const MAX_PROFILES = 200;
const SESSION_SECTION = /^\[\s*sso-session\s+([^\]\s]+)\s*\]$/;
const PROFILE_SECTION = /^\[\s*profile\s+([^\]\s]+)\s*\]$/;
const ANY_SECTION = /^\[.*\]$/;
const decodeSession = Schema.decodeUnknownOption(DesktopAwsImportableSession);
const decodeProfile = Schema.decodeUnknownOption(DesktopAwsProfile);

const readKeyValue = (line: string): readonly [string, string] | null => {
  const separator = line.indexOf("=");
  return separator < 1 ? null : [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
};

interface PendingSession {
  readonly name: string;
  startUrl?: string;
  region?: string;
}

interface PendingProfile {
  readonly name: string;
  session?: string;
  accountId?: string;
  roleName?: string;
}

type Section =
  | { readonly kind: "session"; readonly value: PendingSession }
  | { readonly kind: "profile"; readonly value: PendingProfile };

const openSection = (line: string): Section | null => {
  const session = SESSION_SECTION.exec(line)?.[1];
  if (session !== undefined) return { kind: "session", value: { name: session } };
  const profile = PROFILE_SECTION.exec(line)?.[1];
  return profile === undefined ? null : { kind: "profile", value: { name: profile } };
};

const applyPair = (section: Section, key: string, value: string): void => {
  if (section.kind === "session") {
    if (key === "sso_start_url") section.value.startUrl = value;
    if (key === "sso_region") section.value.region = value;
    return;
  }
  if (key === "sso_session") section.value.session = value;
  if (key === "sso_account_id") section.value.accountId = value;
  if (key === "sso_role_name") section.value.roleName = value;
};

/**
 * Pure: reads `[sso-session name]` sections and the `[profile name]` sections that point at them,
 * and keeps only what satisfies the contract.
 */
export const parseSsoSessions = (text: string): readonly DesktopAwsImportableSession[] => {
  const sessions: PendingSession[] = [];
  const profiles: PendingProfile[] = [];
  let current: Section | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (ANY_SECTION.test(line)) {
      current = openSection(line);
      if (current?.kind === "session") sessions.push(current.value);
      if (current?.kind === "profile") profiles.push(current.value);
      continue;
    }
    const pair = current ? readKeyValue(line) : null;
    if (current && pair) applyPair(current, pair[0], pair[1]);
  }
  return sessions
    .flatMap((session) =>
      Option.toArray(
        decodeSession({
          ...session,
          profiles: profiles
            .filter((profile) => profile.session === session.name)
            .flatMap((profile) =>
              Option.toArray(
                decodeProfile({
                  name: profile.name,
                  accountId: profile.accountId,
                  roleName: profile.roleName,
                }),
              ),
            )
            .slice(0, MAX_PROFILES),
        }),
      ),
    )
    .slice(0, MAX_SESSIONS);
};

/** Read-only: only `~/.aws/config` is opened. Never the `sso/cache` directory. */
export const readSsoSessions = Effect.fn("AwsSsoConfigImport.read")(function* (
  homeDirectory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(path.join(homeDirectory, ".aws", "config"))
    .pipe(Effect.orElseSucceed(() => ""));
  return parseSsoSessions(text);
});
