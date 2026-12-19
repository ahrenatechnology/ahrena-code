import { assert, describe, it } from "@effect/vitest";
import * as Redacted from "effect/Redacted";

import type { AwsFlowView } from "./AwsSignInSteps.ts";
import { projectAwsState, type AwsProjectionInput } from "./AwsStateProjection.ts";
import type { AwsSessionRecord } from "./AwsSsoStore.ts";

const ACCESS = "access-token-value-1234567890";
const CLIENT_SECRET = "client-secret-value-zzzzzzzz";
const NOW = 1_000_000;

const record = (id: string, overrides: Partial<AwsSessionRecord> = {}): AwsSessionRecord => ({
  id,
  setup: { startUrl: `https://${id}.awsapps.com/start`, region: "eu-west-1" },
  registration: {
    clientId: "client-id",
    clientSecret: Redacted.make(CLIENT_SECRET),
    expiresAtMs: NOW * 10,
  },
  token: {
    accessToken: Redacted.make(ACCESS),
    refreshToken: null,
    expiresAtMs: NOW + 60_000,
  },
  selection: null,
  profiles: [],
  ...overrides,
});

const view = (overrides: Partial<AwsFlowView> = {}): AwsFlowView => ({
  sessionId: "barte",
  status: "signing-in",
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  session: null,
  ...overrides,
});

const input = (overrides: Partial<AwsProjectionInput> = {}): AwsProjectionInput => ({
  records: [record("barte"), record("ahrena")],
  view: null,
  problems: new Map(),
  storageFailed: false,
  operating: false,
  importable: [],
  live: new Set(),
  nowMs: NOW,
  problem: null,
  ...overrides,
});

describe("projectAwsState", () => {
  it("#442/AC-5 lists every session with its own status and expiry", () => {
    const state = projectAwsState(
      input({
        records: [
          record("barte"),
          record("ahrena", { token: { ...record("x").token!, expiresAtMs: NOW - 1 } }),
          record("guardia", { token: null }),
        ],
      }),
    );
    assert.deepEqual(
      state.sessions.map((session) => [session.id, session.status, session.expiresAt]),
      [
        ["barte", "valid", "1970-01-01T00:17:40.000Z"],
        ["ahrena", "expired", "1970-01-01T00:16:39.999Z"],
        ["guardia", "signed-out", null],
      ],
    );
    assert.equal(state.status, "idle");
  });

  it("#442/AC-5 marks only the signing-in session and carries its flow", () => {
    const state = projectAwsState(
      input({
        operating: true,
        view: view({ deviceCode: { userCode: "ABCD-EFGH", verificationUri: "https://x.example" } }),
      }),
    );
    assert.deepEqual(
      state.sessions.map((session) => session.status),
      ["signing-in", "valid"],
    );
    assert.equal(state.status, "signing-in");
    assert.equal(state.flow?.sessionId, "barte");
    assert.equal(state.flow?.step, "device-code");
  });

  it.each([
    ["choosing-account", "choosing-account"],
    ["choosing-role", "choosing-role"],
  ] as const)("#442/AC-5 keeps the flow open while %s", (status, step) => {
    const state = projectAwsState(input({ view: view({ status }) }));
    assert.equal(state.flow?.step, step);
    assert.equal(state.status, "idle");
  });

  it("#442/AC-5 closes the flow when the sign-in ended", () => {
    for (const status of ["ready", "signed-out"] as const) {
      assert.isNull(projectAwsState(input({ view: view({ status }) })).flow);
    }
  });

  it("#442/AC-3 shows an active profile only while its credentials are held in memory", () => {
    const selected = record("barte", {
      selection: { accountId: "111111111111", roleName: "Admin" },
    });
    const cold = projectAwsState(input({ records: [selected] }));
    assert.isNull(cold.sessions[0]?.activeProfile);
    const warm = projectAwsState(input({ records: [selected], live: new Set(["barte"]) }));
    assert.deepEqual(warm.sessions[0]?.activeProfile, {
      accountId: "111111111111",
      roleName: "Admin",
    });
  });

  it("#442/AC-2 reports sessions whose token could not be stored", () => {
    const state = projectAwsState(
      input({
        storageFailed: true,
        records: [record("barte"), record("guardia", { token: null })],
      }),
    );
    assert.deepEqual(
      state.sessions.map((session) => [session.status, session.problem]),
      [
        ["storage-unavailable", "storage-unavailable"],
        ["signed-out", null],
      ],
    );
  });

  it("#442/AC-4 carries each session's problem and never a token, secret or credential", () => {
    const state = projectAwsState(
      input({
        problems: new Map([["ahrena", "denied"]]),
        records: [record("barte"), record("ahrena")],
      }),
    );
    assert.equal(state.sessions[1]?.problem, "denied");
    assert.isNull(state.sessions[0]?.problem);
    const text = JSON.stringify(state);
    for (const secret of [ACCESS, CLIENT_SECRET, "client-id"]) assert.notInclude(text, secret);
  });
});
