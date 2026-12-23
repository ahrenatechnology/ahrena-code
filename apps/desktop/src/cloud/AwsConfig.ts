import {
  DesktopAwsAccountId,
  DesktopAwsRegion,
  DesktopAwsRoleName,
  DesktopAwsSessionId,
  DesktopAwsStartUrl,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/** A name that may go on the `aws` command line: no leading dash, no shell or option syntax. */
export const SAFE_CLI_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

const MAX_SESSIONS = 32;
const MAX_PROFILES = 200;
const MAX_OUT_OF_SCOPE = 200;
const MAX_NAME = 128;
const SECTION = /^\[\s*(.+?)\s*\]\s*(?:[#;].*)?$/;
const NAMED_SECTION = /^(profile|sso-session)\s+(.+)$/;
const KEY_VALUE = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/;

const isSessionId = Schema.is(DesktopAwsSessionId);
const isStartUrl = Schema.is(DesktopAwsStartUrl);
const isRegion = Schema.is(DesktopAwsRegion);
const isAccountId = Schema.is(DesktopAwsAccountId);
const isRoleName = Schema.is(DesktopAwsRoleName);

export interface AwsConfigProfile {
  readonly name: string;
  readonly accountId: string;
  readonly roleName: string;
  /** The region the profile's own calls use; never the session's `sso_region`. */
  readonly region: string | null;
}

export interface AwsConfigSession {
  readonly name: string;
  /** `legacy`: a profile that carries its own `sso_start_url`, named after the profile. */
  readonly kind: "sso-session" | "legacy";
  readonly startUrl: string;
  /** The region of the IAM Identity Center instance (`sso_region`). */
  readonly region: string;
  readonly profiles: ReadonlyArray<AwsConfigProfile>;
}

export interface AwsConfig {
  readonly sessions: ReadonlyArray<AwsConfigSession>;
  /** Profiles the app does not manage: no SSO, a dangling `sso_session`, or an unsafe name. */
  readonly outOfScope: ReadonlyArray<string>;
}

interface Section {
  readonly kind: "profile" | "sso-session" | "other";
  readonly name: string;
  readonly keys: Map<string, string>;
}

/** `AWS_CONFIG_FILE`, else `~/.aws/config`, as the CLI resolves it. */
export const awsConfigPath = (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string => {
  const configured = env["AWS_CONFIG_FILE"];
  if (configured === undefined || configured === "") return `${home}/.aws/config`;
  return configured.startsWith("~/") ? `${home}/${configured.slice(2)}` : configured;
};

const sectionOf = (header: string): Section => {
  if (header === "default") return { kind: "profile", name: "default", keys: new Map() };
  const named = NAMED_SECTION.exec(header);
  if (named === null) return { kind: "other", name: header, keys: new Map() };
  return {
    kind: named[1] === "profile" ? "profile" : "sso-session",
    name: (named[2] ?? "").trim(),
    keys: new Map(),
  };
};

const valueOf = (section: Section, key: string): string | undefined => {
  const value = section.keys.get(key);
  return value === undefined || value === "" ? undefined : value;
};

const readSections = (text: string): ReadonlyArray<Section> => {
  const sections: Section[] = [];
  let current: Section | undefined;
  // A key with no value opens a nested block (`s3 =` then indented keys) that holds nothing we read.
  let nested = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (nested && /^\s/.test(raw)) continue;
    const header = line.startsWith("[") ? SECTION.exec(line)?.[1] : undefined;
    if (header !== undefined) {
      current = sectionOf(header);
      sections.push(current);
      nested = false;
      continue;
    }
    const pair = KEY_VALUE.exec(line);
    if (current === undefined || pair === null) continue;
    const value = (pair[2] ?? "").trim();
    current.keys.set((pair[1] ?? "").toLowerCase(), value);
    nested = value === "";
  }
  return sections;
};

const profileOf = (section: Section): AwsConfigProfile | undefined => {
  const accountId = valueOf(section, "sso_account_id");
  const roleName = valueOf(section, "sso_role_name");
  const region = valueOf(section, "region");
  if (!SAFE_CLI_NAME.test(section.name)) return undefined;
  if (accountId === undefined || !isAccountId(accountId)) return undefined;
  if (roleName === undefined || !isRoleName(roleName)) return undefined;
  return {
    name: section.name,
    accountId,
    roleName,
    region: region !== undefined && isRegion(region) ? region : null,
  };
};

const sessionTarget = (section: Section) => {
  const startUrl = valueOf(section, "sso_start_url");
  const region = valueOf(section, "sso_region");
  const usable =
    SAFE_CLI_NAME.test(section.name) &&
    isSessionId(section.name) &&
    startUrl !== undefined &&
    isStartUrl(startUrl) &&
    region !== undefined &&
    isRegion(region);
  return usable ? { name: section.name, startUrl, region } : undefined;
};

/**
 * Pure: groups the AWS CLI configuration into SSO sessions with their profiles. The last section
 * of a name wins, as in the CLI. Nothing outside what the app uses is kept, and a name that could
 * not go on a command line never becomes a session or a profile.
 */
export const parseAwsConfig = (text: string): AwsConfig => {
  const sections = readSections(text);
  const ssoSections = new Map<string, Section>();
  const profileSections = new Map<string, Section>();
  for (const section of sections) {
    if (section.kind === "sso-session") ssoSections.set(section.name, section);
    if (section.kind === "profile") profileSections.set(section.name, section);
  }
  const outOfScope: string[] = [];
  const sessions = new Map<
    string,
    { target: NonNullable<ReturnType<typeof sessionTarget>>; profiles: AwsConfigProfile[] }
  >();
  for (const [name, section] of ssoSections) {
    const target = sessionTarget(section);
    if (target === undefined) outOfScope.push(name);
    else sessions.set(name, { target, profiles: [] });
  }
  const legacy: AwsConfigSession[] = [];
  for (const [name, section] of profileSections) {
    const sessionName = valueOf(section, "sso_session");
    const profile = profileOf(section);
    if (sessionName !== undefined) {
      const owner = sessions.get(sessionName);
      if (owner !== undefined && profile !== undefined) owner.profiles.push(profile);
      else outOfScope.push(name);
      continue;
    }
    const target =
      valueOf(section, "sso_start_url") === undefined ? undefined : sessionTarget(section);
    if (target !== undefined && profile !== undefined && !sessions.has(name)) {
      legacy.push({ ...target, kind: "legacy", profiles: [profile] });
    } else outOfScope.push(name);
  }
  return {
    sessions: [
      ...[...sessions].map(([name, { target, profiles }]) => ({
        ...target,
        name,
        kind: "sso-session" as const,
        profiles: profiles.slice(0, MAX_PROFILES),
      })),
      ...legacy,
    ].slice(0, MAX_SESSIONS),
    outOfScope: outOfScope.map((name) => name.slice(0, MAX_NAME)).slice(0, MAX_OUT_OF_SCOPE),
  };
};
