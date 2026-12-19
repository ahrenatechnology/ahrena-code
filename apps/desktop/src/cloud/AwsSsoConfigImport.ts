import { DesktopAwsImportableSession } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const MAX_SESSIONS = 32;
const SECTION = /^\[\s*sso-session\s+([^\]\s]+)\s*\]$/;
const ANY_SECTION = /^\[.*\]$/;
const decodeSession = Schema.decodeUnknownOption(DesktopAwsImportableSession);

const readKeyValue = (line: string): readonly [string, string] | null => {
  const separator = line.indexOf("=");
  return separator < 1 ? null : [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
};

interface PendingSession {
  readonly name: string;
  startUrl?: string;
  region?: string;
}

/** Pure: reads `[sso-session name]` sections and keeps only those that satisfy the contract. */
export const parseSsoSessions = (text: string): readonly DesktopAwsImportableSession[] => {
  const sessions: PendingSession[] = [];
  let current: PendingSession | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (ANY_SECTION.test(line)) {
      const name = SECTION.exec(line)?.[1];
      current = name === undefined ? null : { name };
      if (current) sessions.push(current);
      continue;
    }
    const pair = current ? readKeyValue(line) : null;
    if (current && pair?.[0] === "sso_start_url") current.startUrl = pair[1];
    if (current && pair?.[0] === "sso_region") current.region = pair[1];
  }
  return sessions
    .flatMap((session) => Option.toArray(decodeSession(session)))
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
