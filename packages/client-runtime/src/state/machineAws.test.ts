import { EnvironmentId, type DesktopAwsState, type MachineAwsLogin } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { describe, expect, it } from "@effect/vitest";

import {
  aggregateMachineAwsSessions,
  createMachineAwsPortals,
  type MachineAwsEnvironmentInput,
} from "./machineAws.ts";

const PORTAL_HOST = "example-portal.awsapps.com";
const PORTAL_URI = `https://${PORTAL_HOST}/start/#/device?user_code=ABCD-EFGH`;
const FOREIGN_URI = "https://other-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH";
const REMOTE = EnvironmentId.make("environment-remote");
const PRIMARY = EnvironmentId.make("environment-primary");

const IDLE_LOGIN: MachineAwsLogin = {
  state: "idle",
  mode: null,
  startedAt: null,
  endedAt: null,
  timeoutSeconds: 300,
  exitCode: null,
  deviceCode: null,
};

const session = (name: string, state: string, login: unknown = IDLE_LOGIN) => ({
  name,
  kind: "sso-session",
  startUrlHost: PORTAL_HOST,
  region: "us-east-2",
  loginSupported: true,
  state,
  expiresAt: state === "expired" ? "2026-01-01T00:00:00.000Z" : null,
  checkedAt: "2026-01-02T00:00:00.000Z",
  profiles: [{ name: `${name}-admin`, region: "us-east-2" }],
  login,
});

const answer = (sessions: ReadonlyArray<unknown>) => ({
  state: "expired",
  cli: { found: true, version: 2, deviceCodeSupported: true },
  configFile: { status: "ok" },
  sessions,
  outOfScope: [],
});

const runningWith = (verificationUri: string): MachineAwsLogin => ({
  ...IDLE_LOGIN,
  state: "running",
  mode: "device-code",
  startedAt: "2026-01-02T00:00:00.000Z",
  deviceCode: { verificationUri, userCode: "ABCD-EFGH", expiresAt: "2026-01-02T00:05:00.000Z" },
});

const MAC: DesktopAwsState = {
  status: "idle",
  sessions: [
    {
      id: "mac-sso",
      setup: { startUrl: `https://${PORTAL_HOST}/start`, region: "us-east-2" },
      status: "valid",
      expiresAt: null,
      profiles: [],
      activeProfile: null,
      problem: null,
    },
  ],
  outOfScope: [],
  flow: null,
  problem: null,
};

describe("aggregateMachineAwsSessions", () => {
  it("#549/AC-1 lists the Mac's sessions and a connected environment's, each labelled by its machine", () => {
    const portals = createMachineAwsPortals();
    const connector = portals.read(
      REMOTE,
      answer([session("dev", "valid"), session("ops", "expired")]),
    );
    const environments: ReadonlyArray<MachineAwsEnvironmentInput> = [
      { environmentId: PRIMARY, label: "This desktop", isLocal: true, connector },
      { environmentId: REMOTE, label: "Build box", isLocal: false, connector },
    ];

    const rows = aggregateMachineAwsSessions({ local: MAC, environments });

    expect(rows.map((row) => [row.machine, row.name, row.state, row.signInAvailable])).toEqual([
      [{ kind: "local", environmentId: null, label: null }, "mac-sso", "valid", true],
      [{ kind: "environment", environmentId: REMOTE, label: "Build box" }, "dev", "valid", true],
      [{ kind: "environment", environmentId: REMOTE, label: "Build box" }, "ops", "expired", true],
    ]);
    expect(rows[2]?.expiresAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("#549/AC-1 leaves out an environment it has not read and one that cannot sign in", () => {
    const portals = createMachineAwsPortals();
    const noDeviceCode = portals.read(REMOTE, {
      ...answer([{ ...session("ops", "expired"), loginSupported: false }]),
    });
    const rows = aggregateMachineAwsSessions({
      local: null,
      environments: [
        { environmentId: PRIMARY, label: "Other", isLocal: false, connector: null },
        { environmentId: REMOTE, label: "Build box", isLocal: false, connector: noDeviceCode },
      ],
    });
    expect(rows.map((row) => [row.name, row.signInAvailable])).toEqual([["ops", false]]);
  });

  it("#549/AC-2 shows the code of the sign-in's own answer on the row, from either machine", () => {
    const portals = createMachineAwsPortals();
    portals.read(REMOTE, answer([session("ops", "expired")]));
    const running = portals.read(
      REMOTE,
      answer([session("ops", "expired", { ...IDLE_LOGIN, state: "running", mode: "device-code" })]),
    );
    const signIns = new Map([["ops", portals.judgeLogin(REMOTE, "ops", runningWith(PORTAL_URI))]]);
    const rows = aggregateMachineAwsSessions({
      local: {
        ...MAC,
        status: "signing-in",
        flow: {
          sessionId: "mac-sso",
          step: "device-code",
          deviceCode: {
            userCode: "WXYZ-1234",
            verificationUri: PORTAL_URI,
            expiresAt: "2026-01-02T00:05:00.000Z",
          },
        },
      },
      environments: [
        { environmentId: REMOTE, label: "Build box", isLocal: false, connector: running, signIns },
      ],
    });
    expect(rows.map((row) => [row.name, row.signingIn, row.deviceCode?.userCode])).toEqual([
      ["mac-sso", true, "WXYZ-1234"],
      ["ops", true, "ABCD-EFGH"],
    ]);
  });

  it("#549/AC-2 gives an environment row no code when its sessions answer is all there is", () => {
    const portals = createMachineAwsPortals();
    const running = portals.read(
      REMOTE,
      answer([session("ops", "expired", { ...IDLE_LOGIN, state: "running", mode: "device-code" })]),
    );
    const [row] = aggregateMachineAwsSessions({
      local: null,
      environments: [
        { environmentId: REMOTE, label: "Build box", isLocal: false, connector: running },
      ],
    });
    expect([row?.signingIn, row?.deviceCode]).toEqual([true, null]);
  });
});

describe("createMachineAwsPortals", () => {
  it("#549/AC-2 never reads a device code out of a sessions answer", () => {
    const portals = createMachineAwsPortals();
    const read = portals.read(REMOTE, answer([session("ops", "expired", runningWith(PORTAL_URI))]));
    expect(read?.sessions[0]?.login.state).toBe("running");
    expect(read?.sessions[0]?.login).not.toHaveProperty("deviceCode");
  });

  it("#549/AC-2 drops a sign-in's code whose link is not on the portal learned before it", () => {
    const portals = createMachineAwsPortals();
    portals.read(REMOTE, answer([session("ops", "expired")]));
    const codeOf = (environmentId: typeof REMOTE, verificationUri: string) =>
      portals.judgeLogin(environmentId, "ops", runningWith(verificationUri)).deviceCode;

    expect(codeOf(REMOTE, PORTAL_URI)).not.toBeNull();
    expect(codeOf(REMOTE, FOREIGN_URI)).toBeNull();
    expect(codeOf(PRIMARY, PORTAL_URI)).toBeNull();
  });

  it("#549/AC-2 drops a sign-in's code for a session it never read", () => {
    const portals = createMachineAwsPortals();
    expect(portals.judgeLogin(REMOTE, "ops", runningWith(PORTAL_URI)).deviceCode).toBeNull();
  });

  it.effect(
    "#549/AC-2 fails the query when an answer cannot be projected, never passing it raw",
    () =>
      Effect.gen(function* () {
        const portals = createMachineAwsPortals();
        const refused = yield* Effect.exit(portals.project(REMOTE, { state: "weird" }));
        expect(Exit.isFailure(refused) && Cause.hasDies(refused.cause)).toBe(true);
        const kept = yield* portals.project(REMOTE, answer([session("ops", "valid")]));
        expect(kept.sessions[0]?.name).toBe("ops");
      }),
  );
});
