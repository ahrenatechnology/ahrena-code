import type {
  DesktopAwsSessionEntry,
  DesktopAwsState,
  DesktopSsmCloudLink,
  DesktopSsmState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  desktopSessionFacts,
  finishedSignIns,
  loginFailuresOf,
  readAwsSession,
  type AwsSessionReading,
} from "./awsSession.logic";

const NOW = Date.parse("2026-12-26T09:00:00.000Z");
const PAST = "2026-12-26T08:09:00.000Z";
const SOON = "2026-12-26T09:15:00.000Z";
const AHEAD = "2026-12-26T12:00:00.000Z";

const entry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status: "valid",
  expiresAt: AHEAD,
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});
const aws = (
  overrides: Partial<DesktopAwsSessionEntry> = {},
  state: Partial<DesktopAwsState> = {},
): DesktopAwsState => ({
  status: "idle",
  sessions: [entry(overrides)],
  outOfScope: [],
  flow: null,
  problem: null,
  ...state,
});
const link = (
  state: DesktopSsmCloudLink["state"],
  expiresAt: string | null = null,
): DesktopSsmCloudLink => ({ sessionId: "acme", state, expiresAt });

const at = (phrase: "expires" | "expired" | "last-known", iso: string) => ({ phrase, iso });
const read = (
  state: DesktopAwsState | null,
  cloud: DesktopSsmCloudLink | null,
  evidence: { loginFailedAtMs?: number; signedInAtMs?: number } = {},
): AwsSessionReading =>
  readAwsSession({ ...desktopSessionFacts("acme", state, cloud), ...evidence }, NOW);

describe("#810/AC-1 #810/AC-3 one rule for the AWS session's word and time", () => {
  it.each<[string, DesktopAwsState, DesktopSsmCloudLink, AwsSessionReading]>([
    ["T1 valid", aws(), link("valid", AHEAD), { state: "valid", time: at("expires", AHEAD) }],
    [
      "T2 failed check, time ahead",
      aws({ status: "signed-out", problem: "unreachable" }),
      link("unknown", AHEAD),
      { state: "check-failed", time: at("last-known", AHEAD) },
    ],
    [
      "T2 failed check, time passed",
      aws({ status: "signed-out", problem: "unreachable", expiresAt: PAST }),
      link("unknown", PAST),
      { state: "expired", time: at("expired", PAST) },
    ],
    [
      "T3 valid with a passed time",
      aws({ expiresAt: PAST }),
      link("valid"),
      { state: "expired", time: at("expired", PAST) },
    ],
    [
      "T3 valid with no time",
      aws({ expiresAt: null }),
      link("valid"),
      { state: "valid", time: null },
    ],
    [
      "T4 expired",
      aws({ status: "expired", expiresAt: PAST }),
      link("expired"),
      { state: "expired", time: at("expired", PAST) },
    ],
    [
      "T4 expired with no time",
      aws({ status: "expired", expiresAt: null }),
      link("expired"),
      { state: "expired", time: null },
    ],
    [
      "T4 expired with the cached time ahead",
      aws({ status: "expired" }),
      link("expired", AHEAD),
      { state: "expired", time: at("last-known", AHEAD) },
    ],
    [
      "T5 signing in",
      aws({ status: "signing-in" }),
      link("unknown", AHEAD),
      { state: "signing-in", time: at("last-known", AHEAD) },
    ],
    [
      "T5 a sign-in flow over an expired session",
      aws(
        { status: "expired", expiresAt: PAST },
        { flow: { sessionId: "acme", step: "working", deviceCode: null } },
      ),
      link("expired", PAST),
      { state: "signing-in", time: at("last-known", PAST) },
    ],
    [
      "T6 never signed in",
      aws({ status: "signed-out", expiresAt: null }),
      link("never"),
      { state: "none", time: null },
    ],
    [
      "T7 CLI missing",
      aws({}, { problem: "cli-missing" }),
      link("valid", AHEAD),
      { state: "unavailable", time: at("last-known", AHEAD) },
    ],
    [
      "T9 15 minutes left",
      aws({ expiresAt: SOON }),
      link("expiring", SOON),
      { state: "expiring", time: at("expires", SOON) },
    ],
  ])("%s", (_row, state, cloud, expected) => {
    expect(read(state, cloud)).toEqual(expected);
  });

  it.each<[string, DesktopSsmCloudLink, AwsSessionReading]>([
    ["T7 unavailable", link("unavailable"), { state: "unavailable", time: null }],
    ["T8 removed", link("not-found"), { state: "removed", time: null }],
    [
      "T2 unknown before the state arrives",
      link("unknown", AHEAD),
      { state: "check-failed", time: at("last-known", AHEAD) },
    ],
    ["T6 never before the state arrives", link("never"), { state: "none", time: null }],
    [
      "T3 valid with a passed time before the state arrives",
      link("valid", PAST),
      { state: "expired", time: at("expired", PAST) },
    ],
  ])("%s, from the connection's link alone", (_row, cloud, expected) => {
    expect(read({ ...aws(), sessions: [] }, cloud)).toEqual(expected);
    expect(read(null, cloud)).toEqual(expected);
  });

  it("#810/AC-4 T11 a failed run's sso-expired outranks a probe that says valid", () => {
    expect(read(aws(), link("valid", AHEAD), { loginFailedAtMs: NOW - 60_000 })).toEqual({
      state: "expired",
      time: at("last-known", AHEAD),
    });
  });

  it("#810/AC-4 T11 a sign-in finished after the failed run supersedes it", () => {
    const evidence = { loginFailedAtMs: NOW - 60_000, signedInAtMs: NOW - 30_000 };
    expect(read(aws(), link("valid", AHEAD), evidence).state).toBe("valid");
    const older = { loginFailedAtMs: NOW - 30_000, signedInAtMs: NOW - 60_000 };
    expect(read(aws(), link("valid", AHEAD), older).state).toBe("expired");
  });
});

describe("#1017/AC-1 a session the CLI can refresh", () => {
  it("#1017/AC-1 reads a refreshable token near its end as valid", () => {
    expect(read(aws({ expiresAt: SOON, refreshable: true }), null)).toEqual({
      state: "valid",
      time: at("expires", SOON),
    });
  });

  it("#1017/AC-1 reads a token that cannot be refreshed near its end as expiring", () => {
    expect(read(aws({ expiresAt: SOON, refreshable: false }), null).state).toBe("expiring");
    expect(read(aws({ expiresAt: SOON }), null).state).toBe("expiring");
  });

  it("#1017/AC-3 keeps a valid refreshable session valid once its token's time has passed", () => {
    expect(read(aws({ expiresAt: PAST, refreshable: true }), null)).toEqual({
      state: "valid",
      time: at("last-known", PAST),
    });
    expect(read(aws({ status: "expired", expiresAt: PAST, refreshable: true }), null)).toEqual({
      state: "expired",
      time: at("expired", PAST),
    });
  });

  it("#1017/AC-1 reads a token with no date as valid with no time", () => {
    expect(read(aws({ expiresAt: null, refreshable: true }), null)).toEqual({
      state: "valid",
      time: null,
    });
  });
});

const connection = (
  sessionId: string,
  lastError: NonNullable<DesktopSsmState["connections"][number]["lastError"]> | null,
) =>
  ({
    cloud: { sessionId, state: "valid", expiresAt: AHEAD },
    lastError,
  }) as DesktopSsmState["connections"][number];
const failure = (at: string, reason: "sso-expired" | "exit-code" = "sso-expired") => ({
  reason,
  at,
  exitCode: 255,
  holder: null,
  session: null,
});

describe("#810/AC-4 the evidence a run leaves", () => {
  it("T11 keeps each session's latest sso-expired failure and no other reason", () => {
    const state: DesktopSsmState = {
      status: "idle",
      connections: [
        connection("acme", failure(PAST)),
        connection("acme", failure(SOON)),
        connection("beta", failure(PAST, "exit-code")),
        connection("gamma", null),
      ],
      problem: null,
      storeUnreadable: false,
    };
    expect(loginFailuresOf(state)).toEqual(new Map([["acme", Date.parse(SOON)]]));
    expect(loginFailuresOf(null)).toEqual(new Map());
  });

  it.each<[string, DesktopAwsState, DesktopAwsState, ReadonlyArray<string>]>([
    ["a sign-in that ends valid", aws({ status: "signing-in" }), aws(), ["acme"]],
    [
      "a sign-in of a valid session",
      aws({}, { flow: { sessionId: "acme", step: "working", deviceCode: null } }),
      aws(),
      ["acme"],
    ],
    ["a canceled sign-in", aws({ status: "signing-in" }), aws({ problem: "cancelled" }), []],
    ["a session that stays valid", aws(), aws(), []],
    ["a check that recovers", aws({ status: "signed-out", problem: "unreachable" }), aws(), []],
  ])("T11 reads %s", (_title, previous, next, finished) => {
    expect(finishedSignIns(previous, next)).toEqual(finished);
  });
});
