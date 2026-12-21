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
export interface AwsLoginView {
  readonly state: AwsLoginState;
  readonly mode: "device-code" | null;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly timeoutSeconds: number | null;
  readonly exitCode: number | null;
  readonly deviceCode: AwsDeviceCode | null;
}
export interface AwsProfileView {
  readonly name: string;
  readonly accountId: string | null;
  readonly roleName: string | null;
  readonly region: string | null;
}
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
  readonly login: AwsLoginView;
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
    readonly error?: { readonly line: number; readonly message: string };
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

/** `aws-cli/2.22.1 Python/…` to major and minor; null when it is not the CLI's banner. */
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

/** What the row shows: the probe says whether it works, the cache file whether it ever did. */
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

const sanitizeDeviceCode = (value: unknown, state: AwsLoginState): AwsDeviceCode | null => {
  if (!isObject(value) || state !== "running") return null;
  const uri =
    typeof value["verificationUri"] === "string"
      ? acceptVerificationUri(value["verificationUri"])
      : null;
  const code =
    typeof value["userCode"] === "string" && USER_CODE.test(value["userCode"])
      ? value["userCode"]
      : null;
  const expiresAt = iso(value["expiresAt"]);
  return uri !== null && code !== null && expiresAt !== null
    ? { verificationUri: uri, userCode: code, expiresAt }
    : null;
};

const sanitizeLogin = (value: unknown): AwsLoginView | null => {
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
    deviceCode: sanitizeDeviceCode(value["deviceCode"], state),
  };
};

/**
 * The answer that carries a code is unauthenticated, so the code is judged against the portal and
 * region remembered from an EARLIER answer without a code (trust on first use), never against what
 * the same answer claims. No earlier reading, or a different portal: the code is dropped.
 */
const judgeDeviceCode = (
  login: AwsLoginView,
  sessionName: string,
  startUrlHost: string | null,
  region: string | null,
  portals: SessionPortals,
): AwsLoginView => {
  const known = portals.get(sessionName);
  const code = login.deviceCode;
  if (code === null) {
    if (known === undefined) portals.set(sessionName, { startUrlHost, region });
    return login;
  }
  const trusted =
    known !== undefined &&
    known.startUrlHost === startUrlHost &&
    known.region === region &&
    deviceCodeOnSessionPortal(code.verificationUri, known.startUrlHost, known.region);
  return trusted ? login : { ...login, deviceCode: null };
};

const IDLE_LOGIN: AwsLoginView = {
  state: "idle",
  mode: null,
  startedAt: null,
  endedAt: null,
  timeoutSeconds: null,
  exitCode: null,
  deviceCode: null,
};

const sanitizeProfile = (value: unknown): AwsProfileView | null => {
  const name = isObject(value) ? text(value["name"], 128) : null;
  if (!isObject(value) || name === null) return null;
  return {
    name,
    accountId: text(value["accountId"], 32),
    roleName: text(value["roleName"], 128),
    region: text(value["region"], 64),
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
  const login = sanitizeLogin(value["login"]) ?? IDLE_LOGIN;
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
    login: judgeDeviceCode(login, name, startUrlHost, region, portals),
  };
};

/**
 * A machine's connector answer, re-projected field by field: known enums only, texts and lists
 * capped, a device code only when its link is accepted, its code has the AWS shape and its portal
 * is the one remembered for the session. Whatever else the answer carries is dropped.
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
              message: text(fileError["message"], 200) ?? "",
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
