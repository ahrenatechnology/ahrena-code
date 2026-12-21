import { describe, expect, it } from "vite-plus/test";

import {
  acceptVerificationUri,
  classifyProbe,
  connectorStateOf,
  deviceCodeOnSessionPortal,
  extractDeviceCode,
  loginArgv,
  parseAwsVersion,
  sanitizeAwsConnector,
  sessionStateOf,
  type SessionPortals,
} from "./machineAws.ts";

const SIGNIN_URI =
  "https://us-east-2.signin.aws/platform/authorize?request_uri=TEST&identitystore_id=d-0000000000";
const PORTAL_URI = "https://example-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH";

describe("acceptVerificationUri", () => {
  it.each([
    [PORTAL_URI, true],
    [SIGNIN_URI, true],
    ["https://device.sso.us-east-2.amazonaws.com/?user_code=ABCD-EFGH", true],
    ["http://example-portal.awsapps.com/start", false],
    ["https://user:pass@example-portal.awsapps.com/start", false],
    ["https://example-portal.awsapps.com:8443/start", false],
    ["https://example-portal.awsapps.com.evil.example/start", false],
    ["https://evilawsapps.com/start", false],
    [`https://example-portal.awsapps.com/${"a".repeat(2100)}`, false],
    ["not a url", false],
  ])("%s -> %s", (candidate, accepted) => {
    expect(acceptVerificationUri(candidate) !== null).toBe(accepted);
  });
});

describe("deviceCodeOnSessionPortal", () => {
  it.each([
    [PORTAL_URI, "example-portal.awsapps.com", "us-east-2", true],
    [
      "https://device.sso.us-east-2.amazonaws.com/",
      "example-portal.awsapps.com",
      "us-east-2",
      true,
    ],
    [SIGNIN_URI, "example-portal.awsapps.com", "us-east-2", true],
    [SIGNIN_URI, "example-portal.awsapps.com", "eu-west-1", false],
    ["https://other-portal.awsapps.com/start", "example-portal.awsapps.com", "us-east-2", false],
    [
      "https://x.example-portal.awsapps.com/start",
      "example-portal.awsapps.com",
      "us-east-2",
      false,
    ],
    [
      "https://example-portal.awsapps.com:444/start",
      "example-portal.awsapps.com",
      "us-east-2",
      false,
    ],
    [PORTAL_URI, null, null, false],
  ])("%s on %s in %s -> %s", (uri, host, region, expected) => {
    expect(deviceCodeOnSessionPortal(uri, host, region)).toBe(expected);
  });
});

describe("extractDeviceCode", () => {
  it("takes the first accepted link and the code the CLI prints on a line of its own", () => {
    const stdout = [
      "Attempting to automatically open the SSO authorization page in your default browser.",
      "Browser will not be automatically opened.",
      "Open the following URL:",
      "",
      "https://evil.example/phish",
      SIGNIN_URI,
      "",
      "Then enter the code:",
      "",
      "ABCD-EFGH",
    ].join("\n");
    expect(extractDeviceCode(stdout)).toEqual({
      verificationUri: SIGNIN_URI,
      userCode: "ABCD-EFGH",
    });
  });

  it("returns nothing for a link that is not on an AWS host or a code of another shape", () => {
    expect(extractDeviceCode("https://evil.example/x\nabcd-efgh\nTOOLONGCODE-1234")).toEqual({
      verificationUri: null,
      userCode: null,
    });
  });
});

describe("loginArgv", () => {
  it("is the fixed device-code template with only the session name varying", () => {
    expect(loginArgv({ name: "ops", kind: "sso-session" })).toEqual([
      "sso",
      "login",
      "--sso-session",
      "ops",
      "--use-device-code",
      "--no-browser",
    ]);
    expect(loginArgv({ name: "old", kind: "legacy" })).toEqual([
      "sso",
      "login",
      "--profile",
      "old",
      "--use-device-code",
      "--no-browser",
    ]);
  });

  it.each(["--debug", "-x", "a b", "a;b", "$(id)", "", "a".repeat(65)])(
    "refuses the name %j",
    (name) => {
      expect(loginArgv({ name, kind: "sso-session" })).toBeNull();
    },
  );
});

describe("session state", () => {
  it.each([
    ["ok", true, "valid"],
    ["ok", false, "valid"],
    ["expired", true, "expired"],
    ["expired", false, "never"],
    ["unknown", true, "unknown"],
    [null, true, "unknown"],
    [null, false, "never"],
  ] as const)("probe %s with cache %s is %s", (probe, hasCache, expected) => {
    expect(sessionStateOf(probe, hasCache)).toBe(expected);
  });

  it("orders the connector's state by the worst session", () => {
    const cli = { found: true, version: 2 };
    expect(connectorStateOf({ found: false, version: null }, [])).toBe("missing-cli");
    expect(connectorStateOf({ found: true, version: 1 }, [])).toBe("unsupported-cli");
    expect(connectorStateOf(cli, [])).toBe("not-configured");
    expect(connectorStateOf(cli, ["valid", "never", "expired", "unknown"])).toBe("expired");
    expect(connectorStateOf(cli, ["valid", "never"])).toBe("never");
    expect(connectorStateOf(cli, ["valid"])).toBe("valid");
  });
});

describe("classifyProbe and parseAwsVersion", () => {
  it.each([
    [0, "", "ok"],
    [255, "Error loading SSO Token: Token for ops does not exist", "expired"],
    [
      255,
      "The SSO session associated with this profile has expired or is otherwise invalid",
      "expired",
    ],
    [255, "Could not connect to the endpoint URL", "unknown"],
    [null, "", "unknown"],
  ] as const)("exit %s stderr %j is %s", (exitCode, stderr, expected) => {
    expect(classifyProbe(exitCode, stderr)).toBe(expected);
  });

  it("reads the major and minor from either stream's banner", () => {
    expect(parseAwsVersion("aws-cli/2.22.1 Python/3.12 Linux/6")).toEqual({ major: 2, minor: 22 });
    expect(parseAwsVersion("something else")).toBeNull();
  });
});

const awsAnswer = (login: unknown, over: Record<string, unknown> = {}) => ({
  kind: "aws",
  state: "expired",
  cli: { found: true, version: 2, deviceCodeSupported: true, path: "/usr/local/bin/aws" },
  configFile: { status: "ok" },
  sessions: [
    {
      name: "ops",
      kind: "sso-session",
      startUrlHost: "example-portal.awsapps.com",
      region: "us-east-2",
      loginSupported: true,
      state: "expired",
      expiresAt: "2026-01-01T00:00:00.000Z",
      checkedAt: "2026-01-01T00:05:00.000Z",
      profiles: [
        { name: "ops-admin", accountId: "111111111111", roleName: "Admin", region: "us-east-2" },
      ],
      login,
      accessToken: "SECRET-ACCESS-TOKEN",
      ...over,
    },
  ],
  outOfScope: [{ name: "keys", reason: "no-sso", accessKey: "SECRET-KEY" }],
});

const idle = {
  state: "idle",
  mode: null,
  startedAt: null,
  endedAt: null,
  timeoutSeconds: 300,
  exitCode: null,
};
const running = (deviceCode: unknown) => ({
  ...idle,
  state: "running",
  mode: "device-code",
  deviceCode,
});
const CODE = {
  verificationUri: PORTAL_URI,
  userCode: "ABCD-EFGH",
  expiresAt: "2026-01-01T00:10:00.000Z",
};

describe("sanitizeAwsConnector", () => {
  it("re-projects field by field and drops whatever it does not know", () => {
    const view = sanitizeAwsConnector(awsAnswer(idle), new Map());
    expect(JSON.stringify(view)).not.toMatch(/SECRET|usr\/local/);
    expect(view?.sessions[0]).toMatchObject({
      name: "ops",
      state: "expired",
      startUrlHost: "example-portal.awsapps.com",
      region: "us-east-2",
      expiresAt: "2026-01-01T00:00:00.000Z",
      profiles: [{ name: "ops-admin", accountId: "111111111111", roleName: "Admin" }],
    });
    expect(view?.outOfScope).toEqual([{ name: "keys", reason: "no-sso" }]);
  });

  it("refuses an answer with an unknown connector state and caps long lists", () => {
    expect(sanitizeAwsConnector({ ...awsAnswer(idle), state: "weird" }, new Map())).toBeNull();
    expect(sanitizeAwsConnector("not an object", new Map())).toBeNull();
    const many = {
      ...awsAnswer(idle),
      sessions: Array.from({ length: 150 }, (_, i) => ({
        ...awsAnswer(idle).sessions[0],
        name: `s${i}`,
      })),
    };
    expect(sanitizeAwsConnector(many, new Map())?.sessions).toHaveLength(100);
  });

  it("keeps a device code only after a code-free reading of the same portal, and only while running", () => {
    const portals: SessionPortals = new Map();
    // Trust on first use: an answer that already carries a code teaches the Mac nothing.
    const first = sanitizeAwsConnector(awsAnswer(running(CODE)), portals);
    expect(first?.sessions[0]?.login.deviceCode).toBeNull();

    expect(sanitizeAwsConnector(awsAnswer(idle), portals)).not.toBeNull();
    const trusted = sanitizeAwsConnector(awsAnswer(running(CODE)), portals);
    expect(trusted?.sessions[0]?.login.deviceCode).toEqual(CODE);

    const finished = sanitizeAwsConnector(
      awsAnswer({ ...running(CODE), state: "succeeded" }),
      portals,
    );
    expect(finished?.sessions[0]?.login.deviceCode).toBeNull();
  });

  it("drops a code whose link is off the remembered portal or whose answer moved the portal", () => {
    const portals: SessionPortals = new Map();
    sanitizeAwsConnector(awsAnswer(idle), portals);
    const offPortal = { ...CODE, verificationUri: "https://other-portal.awsapps.com/start" };
    expect(
      sanitizeAwsConnector(awsAnswer(running(offPortal)), portals)?.sessions[0]?.login.deviceCode,
    ).toBeNull();
    const moved = awsAnswer(running(offPortal), { startUrlHost: "other-portal.awsapps.com" });
    expect(sanitizeAwsConnector(moved, portals)?.sessions[0]?.login.deviceCode).toBeNull();
  });

  it("drops a code with a bad link, a bad shape or no expiry", () => {
    const portals: SessionPortals = new Map();
    sanitizeAwsConnector(awsAnswer(idle), portals);
    for (const bad of [
      { ...CODE, verificationUri: "http://example-portal.awsapps.com/start" },
      { ...CODE, userCode: "abcd-efgh" },
      { ...CODE, expiresAt: "soon" },
    ]) {
      expect(
        sanitizeAwsConnector(awsAnswer(running(bad)), portals)?.sessions[0]?.login.deviceCode,
      ).toBeNull();
    }
  });
});
