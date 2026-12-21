import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { MachineAwsConnector, MachineAwsSignInInput } from "./machineAws.ts";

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
        deviceCode: null,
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

  it("rejects a device code that is not an AWS user code on an https link", () => {
    const base = answerWith({});
    const login = (deviceCode: unknown) => ({
      ...base,
      sessions: [
        {
          ...base.sessions[0],
          login: { ...base.sessions[0]?.login, state: "running", deviceCode },
        },
      ],
    });
    const decode = Schema.decodeUnknownSync(MachineAwsConnector);
    const expiresAt = "2026-01-02T00:05:00.000Z";
    const good = {
      verificationUri: "https://example-portal.awsapps.com/start",
      userCode: "ABCD-EFGH",
      expiresAt,
    };
    expect(decode(login(good)).sessions[0]?.login.deviceCode?.userCode).toBe("ABCD-EFGH");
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
