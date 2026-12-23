import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  MachineAwsConnector,
  MachineAwsSignInInput,
  MachineAwsSignInStarted,
} from "./machineAws.ts";

const decodeConnector = Schema.decodeUnknownSync(MachineAwsConnector);
const encodeConnector = Schema.encodeSync(MachineAwsConnector);

const answerWith = (extra: Record<string, unknown>) => ({
  state: "valid",
  cli: { found: true, version: 2, deviceCodeSupported: true, ...extra },
  configFile: { status: "ok", ...extra },
  sessions: [
    {
      name: "dev",
      kind: "sso-session",
      startUrlHost: "example-portal.awsapps.com",
      region: "us-east-2",
      loginSupported: true,
      state: "valid",
      expiresAt: null,
      checkedAt: null,
      profiles: [
        { name: "dev-admin", accountId: "111111111111", roleName: "Admin", region: null, ...extra },
      ],
      login: {
        state: "idle",
        mode: null,
        startedAt: null,
        endedAt: null,
        timeoutSeconds: 300,
        exitCode: null,
        ...extra,
      },
      ...extra,
    },
  ],
  outOfScope: [],
  ...extra,
});

describe("MachineAwsConnector", () => {
  it("#549/AC-4 does not pass a token, secret or cache field through", () => {
    const decoded = decodeConnector(
      answerWith({
        accessToken: "FAKE-ACCESS-TOKEN",
        refreshToken: "FAKE-REFRESH-TOKEN",
        clientSecret: "FAKE-CLIENT-SECRET",
        cache: { accessToken: "FAKE-ACCESS-TOKEN" },
      }),
    );
    expect(JSON.stringify(encodeConnector(decoded))).not.toMatch(
      /FAKE-|accessToken|refreshToken|clientSecret|cache/,
    );
  });

  it("#565/AC-1 keeps a profile's account id and role name, and still no token", () => {
    const decoded = decodeConnector(answerWith({ accessToken: "FAKE-ACCESS-TOKEN" }));
    const onWire = JSON.stringify(encodeConnector(decoded));
    expect(onWire).not.toMatch(/FAKE-|accessToken/);
    expect(decoded.sessions[0]?.profiles).toEqual([
      { name: "dev-admin", region: null, accountId: "111111111111", roleName: "Admin" },
    ]);
  });

  it("#565/AC-3 decodes an older server's profile that has neither field, or only one", () => {
    const base = answerWith({});
    const profilesOf = (profiles: ReadonlyArray<unknown>) =>
      decodeConnector({ ...base, sessions: [{ ...base.sessions[0], profiles }] }).sessions[0]
        ?.profiles;
    expect(profilesOf([{ name: "dev-admin", region: "eu-west-1" }])).toEqual([
      { name: "dev-admin", region: "eu-west-1" },
    ]);
    expect(profilesOf([{ name: "a", region: null, roleName: "Admin" }])).toEqual([
      { name: "a", region: null, roleName: "Admin" },
    ]);
    expect(profilesOf([{ name: "b", region: null, accountId: "111111111111" }])).toEqual([
      { name: "b", region: null, accountId: "111111111111" },
    ]);
  });

  it("#565/AC-3 refuses an account id that is not twelve digits and a role name over 64", () => {
    const base = answerWith({});
    const decodeProfile = (profile: Record<string, unknown>) =>
      decodeConnector({ ...base, sessions: [{ ...base.sessions[0], profiles: [profile] }] });
    expect(() => decodeProfile({ name: "a", region: null, accountId: "12345" })).toThrow();
    expect(() => decodeProfile({ name: "a", region: null, accountId: null })).toThrow();
    expect(() => decodeProfile({ name: "a", region: null, roleName: "R".repeat(65) })).toThrow();
    expect(() =>
      decodeProfile({ name: "a", region: null, roleName: "R".repeat(64) }),
    ).not.toThrow();
  });

  it("#549/AC-2 gives a session's login no device code, even when the answer sends one", () => {
    const base = answerWith({});
    const decoded = decodeConnector({
      ...base,
      sessions: [
        {
          ...base.sessions[0],
          login: {
            ...base.sessions[0]?.login,
            state: "running",
            deviceCode: {
              verificationUri: "https://example-portal.awsapps.com/start",
              userCode: "ABCD-EFGH",
              expiresAt: "2026-01-02T00:05:00.000Z",
            },
          },
        },
      ],
    });
    expect(decoded.sessions[0]?.login).not.toHaveProperty("deviceCode");
    expect(JSON.stringify(encodeConnector(decoded))).not.toMatch(/ABCD-EFGH|"deviceCode"/);
  });

  it("#549/AC-4 puts a failed config file on the wire as a line and a reason code", () => {
    const decoded = decodeConnector({
      ...answerWith({}),
      configFile: { status: "error", error: { line: 4, reason: "expected-key-value" } },
    });
    expect(decoded.configFile).toEqual({
      status: "error",
      error: { line: 4, reason: "expected-key-value" },
    });
    expect(() =>
      decodeConnector({
        ...answerWith({}),
        configFile: { status: "error", error: { line: 4, reason: "free text" } },
      }),
    ).toThrow();
  });
});

describe("MachineAwsSignInStarted", () => {
  const login = (deviceCode: unknown) => ({
    status: "started",
    login: {
      state: "running",
      mode: "device-code",
      startedAt: "2026-01-02T00:00:00.000Z",
      endedAt: null,
      timeoutSeconds: 300,
      exitCode: null,
      deviceCode,
    },
  });

  it("#549/AC-2 rejects a device code that is not an AWS user code on an https link", () => {
    const decode = Schema.decodeUnknownSync(MachineAwsSignInStarted);
    const good = {
      verificationUri: "https://example-portal.awsapps.com/start",
      userCode: "ABCD-EFGH",
      expiresAt: "2026-01-02T00:05:00.000Z",
    };
    expect(decode(login(good)).login.deviceCode?.userCode).toBe("ABCD-EFGH");
    expect(() => decode(login({ ...good, userCode: "free text" }))).toThrow();
    expect(() => decode(login({ ...good, verificationUri: "javascript:alert(1)" }))).toThrow();
  });
});

describe("MachineAwsSignInInput", () => {
  it("accepts only a name that may go on the aws command line", () => {
    const decode = Schema.decodeUnknownSync(MachineAwsSignInInput);
    expect(decode({ session: "ops-1.dev_x" }).session).toBe("ops-1.dev_x");
    for (const session of ["--debug", "a b", "a;b", "", "x".repeat(65)]) {
      expect(() => decode({ session })).toThrow();
    }
  });
});
