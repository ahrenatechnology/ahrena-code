import { SAFE_CLI_NAME, type AwsConfigFileFailure } from "@t3tools/shared/machineAws";

export interface AwsConfigProfile {
  readonly name: string;
  readonly region: string | null;
  /** From `sso_account_id`; absent when the profile sets none. */
  readonly accountId?: string;
  /** From `sso_role_name`; absent when the profile sets none. */
  readonly roleName?: string;
}

export interface AwsConfigSession {
  readonly name: string;
  /** `legacy`: a profile that carries its own `sso_start_url`, named after the profile. */
  readonly kind: "sso-session" | "legacy";
  /** The start URL's host only; the path never leaves the file. */
  readonly startUrlHost: string | null;
  /** Kept inside the server: the legacy cache file is named after it. */
  readonly startUrl: string | null;
  readonly region: string | null;
  readonly profiles: ReadonlyArray<AwsConfigProfile>;
  readonly loginSupported: boolean;
}

export interface AwsConfig {
  readonly sessions: ReadonlyArray<AwsConfigSession>;
  readonly outOfScope: ReadonlyArray<{
    readonly name: string;
    readonly reason: "no-sso" | "missing-sso-session";
  }>;
}

export type AwsConfigParse =
  | { readonly ok: true; readonly config: AwsConfig }
  | { readonly ok: false; readonly line: number; readonly reason: AwsConfigFileFailure };

interface Section {
  readonly kind: "profile" | "sso-session" | "other";
  readonly name: string;
  readonly keys: Map<string, string>;
}

const SECTION = /^\[\s*([^\]]*?)\s*\]\s*(?:[#;].*)?$/;
const KEY_VALUE = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/;
const NAMED_SECTION = /^(profile|sso-session)\s+(.+)$/;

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

const hostOf = (url: string | null): string | null => {
  if (url === null || !URL.canParse(url)) return null;
  const host = new URL(url).hostname;
  return host === "" ? null : host.slice(0, 253);
};

const valueOf = (section: Section, key: string): string | null => {
  const value = section.keys.get(key);
  return value === undefined || value === "" ? null : value.slice(0, 256);
};

/** Reads only the profile's own config keys: never the SSO cache, a token or a credential. */
const profileOf = (section: Section): AwsConfigProfile => {
  const accountId = valueOf(section, "sso_account_id");
  const roleName = valueOf(section, "sso_role_name");
  return {
    name: section.name,
    region: valueOf(section, "region"),
    ...(accountId === null ? {} : { accountId }),
    ...(roleName === null ? {} : { roleName }),
  };
};

type Lines = { readonly ok: true; readonly sections: ReadonlyArray<Section> } | AwsConfigFailure;
type AwsConfigFailure = {
  readonly ok: false;
  readonly line: number;
  readonly reason: AwsConfigFileFailure;
};

const readSections = (text: string): Lines => {
  const sections: Section[] = [];
  let current: Section | null = null;
  // A key with no value opens a nested block (`s3 =` then indented keys) that holds nothing we read.
  let openKey = false;
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const fail = (reason: AwsConfigFileFailure): AwsConfigFailure => ({
      ok: false,
      line: index + 1,
      reason,
    });
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (/^\s/.test(raw) && openKey) {
      if (!KEY_VALUE.test(line)) return fail("expected-key-value");
      continue;
    }
    if (line.startsWith("[")) {
      const header = SECTION.exec(line)?.[1];
      if (header === undefined || header === "") return fail("invalid-section-header");
      current = sectionOf(header);
      sections.push(current);
      openKey = false;
      continue;
    }
    const pair = KEY_VALUE.exec(line);
    if (pair === null) return fail("expected-key-value");
    if (current === null) return fail("key-outside-section");
    const value = (pair[2] ?? "").trim();
    current.keys.set((pair[1] ?? "").toLowerCase(), value);
    openKey = value === "";
  }
  return { ok: true, sections };
};

const groupSessions = (sections: ReadonlyArray<Section>): AwsConfig => {
  // The last section of a name wins, as in the CLI.
  const ssoSections = new Map<string, Section>();
  const profiles = new Map<string, Section>();
  for (const section of sections) {
    if (section.kind === "sso-session") ssoSections.set(section.name, section);
    if (section.kind === "profile") profiles.set(section.name, section);
  }
  const owned = new Map<string, AwsConfigProfile[]>();
  const legacy: AwsConfigSession[] = [];
  const outOfScope: Array<AwsConfig["outOfScope"][number]> = [];
  for (const [name, profile] of profiles) {
    const sessionName = valueOf(profile, "sso_session");
    if (sessionName !== null) {
      if (ssoSections.has(sessionName))
        owned.set(sessionName, [...(owned.get(sessionName) ?? []), profileOf(profile)]);
      else outOfScope.push({ name, reason: "missing-sso-session" });
      continue;
    }
    const startUrl = valueOf(profile, "sso_start_url");
    if (startUrl === null) {
      outOfScope.push({ name, reason: "no-sso" });
      continue;
    }
    legacy.push({
      name,
      kind: "legacy",
      startUrlHost: hostOf(startUrl),
      startUrl,
      region: valueOf(profile, "sso_region"),
      profiles: [profileOf(profile)],
      loginSupported: SAFE_CLI_NAME.test(name) && !ssoSections.has(name),
    });
  }
  const sessions = [...ssoSections].map(([name, section]): AwsConfigSession => {
    const startUrl = valueOf(section, "sso_start_url");
    return {
      name,
      kind: "sso-session",
      startUrlHost: hostOf(startUrl),
      startUrl,
      region: valueOf(section, "sso_region"),
      profiles: owned.get(name) ?? [],
      loginSupported: SAFE_CLI_NAME.test(name),
    };
  });
  return { sessions: [...sessions, ...legacy], outOfScope };
};

/** A parse error carries its line number and a reason code, never any of the file's text. */
export const parseAwsConfig = (text: string): AwsConfigParse => {
  const read = readSections(text);
  return read.ok ? { ok: true, config: groupSessions(read.sections) } : read;
};
