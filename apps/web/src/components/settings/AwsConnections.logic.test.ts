import type {
  DesktopAwsFlow,
  DesktopAwsProblem,
  DesktopAwsSessionEntry,
  DesktopAwsState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mapAwsState, type AwsViewContext } from "./AwsConnections.logic";

const NOW = Date.parse("2026-12-19T14:04:00.000Z");
const inSeconds = (seconds: number): string => new Date(NOW + seconds * 1000).toISOString();

const context: AwsViewContext = { nowMs: NOW, formatTime: (iso) => iso.slice(11, 16) };

const entry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "barte",
  setup: { startUrl: "https://barte.awsapps.com/start", region: "us-east-2" },
  status: "signed-out",
  expiresAt: null,
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});

const state = (overrides: Partial<DesktopAwsState> = {}): DesktopAwsState => ({
  status: "idle",
  sessions: [],
  outOfScope: [],
  flow: null,
  problem: null,
  ...overrides,
});

const firstSession = (input: DesktopAwsState) => {
  const [session] = mapAwsState(input, context)?.sessions ?? [];
  if (session === undefined) throw new Error("expected one mapped session");
  return session;
};

describe("#518/AC-1 mapAwsState", () => {
  it("draws nothing while the AWS CLI is missing or unsupported", () => {
    expect(mapAwsState(state({ status: "disabled", problem: "cli-missing" }), context)).toBeNull();
  });

  it("lists the sessions of the config with the profiles it keeps out of scope", () => {
    const view = mapAwsState(state({ sessions: [entry()], outOfScope: ["static-keys"] }), context);
    expect(view?.outOfScope).toEqual(["static-keys"]);
    expect(view?.sessions[0]).toMatchObject({
      name: "barte",
      region: "us-east-2",
      startUrl: "https://barte.awsapps.com/start",
    });
  });
});

describe("#518/AC-2 the state of one session", () => {
  it("shows a session the terminal signed in as valid, with the account and role of its profile", () => {
    const session = firstSession(
      state({
        sessions: [
          entry({
            status: "valid",
            expiresAt: inSeconds(600),
            activeProfile: { accountId: "111122223333", roleName: "Admin" },
          }),
        ],
      }),
    );
    expect(session.state).toEqual({ kind: "valid" });
    expect(session.account).toEqual({ name: "111122223333", role: "Admin" });
  });

  it("shows when an expired session's cache ended, and nothing when it is unknown", () => {
    expect(
      firstSession(state({ sessions: [entry({ status: "expired", expiresAt: inSeconds(-60) })] }))
        .state,
    ).toEqual({ kind: "expired", expiredAtTime: "14:03" });
    expect(firstSession(state({ sessions: [entry({ status: "expired" })] })).state).toEqual({
      kind: "expired",
      expiredAtTime: "",
    });
    expect(firstSession(state({ sessions: [entry()] })).state).toEqual({ kind: "no-session" });
  });

  it.each<[DesktopAwsProblem, string]>([
    ["expired", "code-expired"],
    ["failed", "failed"],
    ["unreachable", "network"],
  ])("reads the problem %s of a signed-out session as the cause %s", (problem, cause) => {
    expect(firstSession(state({ sessions: [entry({ problem })] })).state).toEqual({
      kind: "error",
      cause,
    });
  });

  it.each<[DesktopAwsProblem, object]>([
    ["failed", { kind: "error", cause: "failed" }],
    ["expired", { kind: "error", cause: "code-expired" }],
    ["cancelled", { kind: "expired", expiredAtTime: "" }],
  ])("keeps the problem %s of a sign-in that began on an expired session", (problem, state_) => {
    expect(
      firstSession(state({ sessions: [entry({ status: "expired", problem })] })).state,
    ).toEqual(state_);
  });

  it("does not call a cancelled sign-in an error", () => {
    expect(firstSession(state({ sessions: [entry({ problem: "cancelled" })] })).state).toEqual({
      kind: "no-session",
    });
  });
});

describe("#518/AC-3 the sign-in in progress", () => {
  const signingIn = (flow: DesktopAwsFlow | null) =>
    firstSession(state({ status: "signing-in", sessions: [entry({ status: "signing-in" })], flow }))
      .state;

  it("shows the device code with the time left", () => {
    expect(
      signingIn({
        sessionId: "barte",
        step: "device-code",
        deviceCode: {
          userCode: "ABCD-EFGH",
          verificationUri: "https://us-east-2.signin.aws/platform/authorize",
          expiresAt: inSeconds(125),
        },
      }),
    ).toEqual({ kind: "signing-in", userCode: "ABCD-EFGH", codeRemaining: "2:05" });
  });

  it("waits on the browser while the CLI shows no code, and for a flow of another session", () => {
    const waiting = { kind: "signing-in", userCode: null, codeRemaining: "" };
    expect(signingIn(null)).toEqual(waiting);
    expect(signingIn({ sessionId: "other", step: "working", deviceCode: null })).toEqual(waiting);
  });
});
