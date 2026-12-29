const AWS_SESSION_STATES = ["valid", "expiring", "expired", "never", "unknown"] as const;
export type AwsSessionState = (typeof AWS_SESSION_STATES)[number];
const AWS_CONNECTOR_STATES = [
  "missing-cli",
  "unsupported-cli",
  "not-configured",
  ...AWS_SESSION_STATES,
] as const;
export type AwsConnectorState = (typeof AWS_CONNECTOR_STATES)[number];
export type AwsProbeResult = "ok" | "expired" | "unknown";
const AWS_LOGIN_STATES = [
  "idle",
  "running",
  "succeeded",
  "failed",
  "timed-out",
  "canceled",
] as const;
export type AwsLoginState = (typeof AWS_LOGIN_STATES)[number];

export interface AwsDeviceCode {
  readonly verificationUri: string;
  readonly userCode: string;
  readonly expiresAt: string;
}
export interface AwsSessionLoginView {
  readonly state: AwsLoginState;
  readonly mode: "device-code" | null;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly timeoutSeconds: number | null;
  readonly exitCode: number | null;
}
export interface AwsLoginView extends AwsSessionLoginView {
  readonly deviceCode: AwsDeviceCode | null;
}
export interface AwsProfileView {
  readonly name: string;
  readonly region: string | null;
  /** Twelve digits; absent when the profile has none. */
  readonly accountId?: string;
  /** At most 64 characters; absent when the profile has none. */
  readonly roleName?: string;
}
const AWS_CONFIG_FILE_FAILURES = [
  "unreadable",
  "invalid-section-header",
  "expected-key-value",
  "key-outside-section",
] as const;
export type AwsConfigFileFailure = (typeof AWS_CONFIG_FILE_FAILURES)[number];
/** `silent`: the CLI can renew from its cached refresh token; `needs-login`: only a sign-in can. */
export type AwsRenewal = "silent" | "needs-login";
export interface AwsSessionView {
  readonly name: string;
  readonly kind: "sso-session" | "legacy";
  readonly startUrlHost: string | null;
  readonly region: string | null;
  readonly loginSupported: boolean;
  readonly state: AwsSessionState;
  readonly expiresAt: string | null;
  readonly checkedAt: string | null;
  readonly profiles: ReadonlyArray<AwsProfileView>;
  readonly login: AwsSessionLoginView;
  /** Absent on an older server's answer. */
  readonly renewal?: AwsRenewal;
  /** Absent on an older server's answer. */
  readonly refreshable?: boolean;
}
export interface AwsConnectorView {
  readonly state: AwsConnectorState;
  readonly cli: {
    readonly found: boolean;
    readonly version: number | null;
    readonly deviceCodeSupported: boolean;
  };
  readonly configFile: {
    readonly status: "ok" | "missing" | "error";
    readonly error?: { readonly line: number; readonly reason: AwsConfigFileFailure };
  };
  readonly sessions: ReadonlyArray<AwsSessionView>;
  readonly outOfScope: ReadonlyArray<{
    readonly name: string;
    readonly reason: "no-sso" | "missing-sso-session";
  }>;
}
export type SessionPortals = Map<
  string,
  { readonly startUrlHost: string | null; readonly region: string | null }
>;

/** A name that may go on the `aws` command line: no leading dash, no shell or option syntax. */
export const SAFE_CLI_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const USER_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const MAX_VERIFICATION_URI_CHARS = 2048;
const MAX_SESSIONS = 100;
const MAX_PROFILES = 100;
const MAX_ROLE_NAME_CHARS = 64;
const ACCOUNT_ID = /^[0-9]{12}$/;

const AWS_HOST = /(^|\.)(awsapps\.com|amazonaws\.com|aws)$/;
const REGION_TEXT = /^[a-z0-9-]{1,32}$/;
const LINK = /https:\/\/[^\s"'<>]+/g;
const EXPIRED_ON_STDERR = [
  /Token has expired/i,
  /Error loading SSO Token/i,
  /SSO session .*(has expired|is invalid)/i,
  /token .*(is expired|has expired)/i,
  /UnauthorizedException/,
  /refresh failed/i,
  /ExpiredToken/,
];
const WORST_FIRST: ReadonlyArray<AwsSessionState> = [
  "expired",
  "expiring",
  "unknown",
  "never",
  "valid",
];

export const parseAwsVersion = (text: string): { major: number; minor: number } | null => {
  const found = /aws-cli\/(\d+)\.(\d+)/.exec(text);
  return found === null ? null : { major: Number(found[1]), minor: Number(found[2]) };
};

/** The arguments after `aws`: a fixed template, with only the validated session name varying. */
export const loginArgv = (session: {
  readonly name: string;
  readonly kind: "sso-session" | "legacy";
}): ReadonlyArray<string> | null => {
  if (!SAFE_CLI_NAME.test(session.name)) return null;
  const selector = session.kind === "sso-session" ? "--sso-session" : "--profile";
  return ["sso", "login", selector, session.name, "--use-device-code", "--no-browser"];
};

const plainHttpsUrl = (candidate: string): URL | null => {
  if (!URL.canParse(candidate)) return null;
  const url = new URL(candidate);
  const plain =
    url.protocol === "https:" && url.username === "" && url.password === "" && url.port === "";
  return plain ? url : null;
};

/** A link the screen may show: https, an AWS host, no credentials, no port. */
export const acceptVerificationUri = (candidate: string): string | null => {
  if (candidate.length > MAX_VERIFICATION_URI_CHARS) return null;
  const url = plainHttpsUrl(candidate);
  if (url === null) return null;
  const host = url.hostname;
  const onAws = host.includes(".") && AWS_HOST.test(host) && /^[a-z0-9.-]+$/.test(host);
  return onAws ? url.href : null;
};

/**
 * Whether a device code's link is on the session's portal, on the SSO device page of its region
 * or on the sign-in page AWS moved some regions to. Hosts are compared whole, never by suffix.
 */
export const deviceCodeOnSessionPortal = (
  verificationUri: string,
  startUrlHost: string | null,
  region: string | null,
): boolean => {
  const url = plainHttpsUrl(verificationUri);
  if (url === null) return false;
  const host = url.hostname;
  if (startUrlHost !== null && host === startUrlHost.toLowerCase()) return true;
  if (region === null || !REGION_TEXT.test(region)) return false;
  return host === `device.sso.${region}.amazonaws.com` || host === `${region}.signin.aws`;
};

/** The first accepted link and the first user code in the CLI's stdout; anything else is ignored. */
export const extractDeviceCode = (
  stdout: string,
): { verificationUri: string | null; userCode: string | null } => {
  let verificationUri: string | null = null;
  let userCode: string | null = null;
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (userCode === null && USER_CODE.test(line)) userCode = line;
    if (verificationUri !== null) continue;
    for (const match of line.matchAll(LINK)) {
      verificationUri = acceptVerificationUri(match[0]);
      if (verificationUri !== null) break;
    }
  }
  return { verificationUri, userCode };
};

/** Only the exit code and stderr decide; nothing the probe printed is kept. */
export const classifyProbe = (exitCode: number | null, stderr: string): AwsProbeResult => {
  if (exitCode === null) return "unknown";
  if (exitCode === 0) return "ok";
  return EXPIRED_ON_STDERR.some((pattern) => pattern.test(stderr)) ? "expired" : "unknown";
};

export const sessionStateOf = (
  probe: AwsProbeResult | null,
  hasCache: boolean,
): AwsSessionState => {
  if (probe === "ok") return "valid";
  if (probe === "expired") return hasCache ? "expired" : "never";
  if (probe === "unknown") return "unknown";
  return hasCache ? "unknown" : "never";
};

export const connectorStateOf = (
  cli: { readonly found: boolean; readonly version: number | null },
  sessions: ReadonlyArray<AwsSessionState>,
): AwsConnectorState => {
  if (!cli.found) return "missing-cli";
  if (cli.version !== null && cli.version < 2) return "unsupported-cli";
  if (sessions.length === 0) return "not-configured";
  return WORST_FIRST.find((state) => sessions.includes(state)) ?? "unknown";
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value !== "" ? value.slice(0, max) : null;
const oneOf = <T extends string>(value: unknown, list: ReadonlyArray<T>): T | null =>
  list.find((item) => item === value) ?? null;
const iso = (value: unknown): string | null =>
  typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value))
    ? value
    : null;
const int = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) ? value : null;
const list = (value: unknown, max: number): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value.slice(0, max) : [];

const sanitizeLogin = (value: unknown): AwsSessionLoginView | null => {
  if (!isObject(value)) return null;
  const state = oneOf(value["state"], AWS_LOGIN_STATES);
  if (state === null) return null;
  const timeout = int(value["timeoutSeconds"]);
  return {
    state,
    mode: oneOf(value["mode"], ["device-code"] as const),
    startedAt: iso(value["startedAt"]),
    endedAt: iso(value["endedAt"]),
    timeoutSeconds: timeout !== null && timeout > 0 && timeout <= 3600 ? timeout : null,
    exitCode: int(value["exitCode"]),
  };
};

const IDLE_LOGIN: AwsSessionLoginView = {
  state: "idle",
  mode: null,
  startedAt: null,
  endedAt: null,
  timeoutSeconds: null,
  exitCode: null,
};

const sanitizeProfile = (value: unknown): AwsProfileView | null => {
  const name = isObject(value) ? text(value["name"], 128) : null;
  if (!isObject(value) || name === null) return null;
  const accountId = value["accountId"];
  const roleName = value["roleName"];
  return {
    name,
    region: text(value["region"], 64),
    ...(typeof accountId === "string" && ACCOUNT_ID.test(accountId) ? { accountId } : {}),
    ...(typeof roleName === "string" && roleName !== "" && roleName.length <= MAX_ROLE_NAME_CHARS
      ? { roleName }
      : {}),
  };
};

const sanitizeSession = (value: unknown, portals: SessionPortals): AwsSessionView | null => {
  if (!isObject(value)) return null;
  const name = text(value["name"], 128);
  const state = oneOf(value["state"], AWS_SESSION_STATES);
  const kind = oneOf(value["kind"], ["sso-session", "legacy"] as const);
  if (name === null || state === null || kind === null) return null;
  const startUrlHost = text(value["startUrlHost"], 253);
  const region = text(value["region"], 64);
  const renewal = oneOf(value["renewal"], ["silent", "needs-login"] as const);
  if (!portals.has(name)) portals.set(name, { startUrlHost, region });
  return {
    name,
    kind,
    startUrlHost,
    region,
    loginSupported: value["loginSupported"] === true && SAFE_CLI_NAME.test(name),
    state,
    expiresAt: iso(value["expiresAt"]),
    checkedAt: iso(value["checkedAt"]),
    profiles: list(value["profiles"], MAX_PROFILES).flatMap((profile) => {
      const kept = sanitizeProfile(profile);
      return kept === null ? [] : [kept];
    }),
    login: sanitizeLogin(value["login"]) ?? IDLE_LOGIN,
    ...(renewal === null ? {} : { renewal }),
    ...(typeof value["refreshable"] === "boolean" ? { refreshable: value["refreshable"] } : {}),
  };
};

/**
 * A machine's connector answer, re-projected field by field: known enums only, texts and lists
 * capped, no device code, and only a profile's account id and role name beyond its name and region. Each session's portal is remembered from its first
 * reading (trust on first use), so a later sign-in answer is judged against what this answer, and
 * not the sign-in's own, said. Whatever else the answer carries is dropped.
 */
export const sanitizeAwsConnector = (
  body: unknown,
  portals: SessionPortals,
): AwsConnectorView | null => {
  if (!isObject(body)) return null;
  const state = oneOf(body["state"], AWS_CONNECTOR_STATES);
  if (state === null) return null;
  const cli = isObject(body["cli"]) ? body["cli"] : {};
  const version = int(cli["version"]);
  const file = isObject(body["configFile"]) ? body["configFile"] : {};
  const fileStatus = oneOf(file["status"], ["ok", "missing", "error"] as const) ?? "ok";
  const fileError = isObject(file["error"]) ? file["error"] : null;
  return {
    state,
    cli: {
      found: cli["found"] === true,
      version: version !== null && version > 0 && version < 100 ? version : null,
      deviceCodeSupported: cli["deviceCodeSupported"] === true,
    },
    configFile:
      fileStatus === "error" && fileError !== null
        ? {
            status: fileStatus,
            error: {
              line: int(fileError["line"]) ?? 0,
              reason: oneOf(fileError["reason"], AWS_CONFIG_FILE_FAILURES) ?? "unreadable",
            },
          }
        : { status: fileStatus },
    sessions: list(body["sessions"], MAX_SESSIONS).flatMap((session) => {
      const kept = sanitizeSession(session, portals);
      return kept === null ? [] : [kept];
    }),
    outOfScope: list(body["outOfScope"], MAX_PROFILES).flatMap((profile) => {
      const name = isObject(profile) ? text(profile["name"], 128) : null;
      if (!isObject(profile) || name === null) return [];
      return [
        {
          name,
          reason: oneOf(profile["reason"], ["no-sso", "missing-sso-session"] as const) ?? "no-sso",
        },
      ];
    }),
  };
};
