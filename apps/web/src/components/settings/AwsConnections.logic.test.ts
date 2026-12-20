import type {
  DesktopAwsFlow,
  DesktopAwsProblem,
  DesktopAwsSessionEntry,
  DesktopAwsState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  AWS_REGIONS,
  followSignedInSessions,
  mapAwsState,
  type AwsViewContext,
} from "./AwsConnections.logic";

const NOW = Date.parse("2026-12-19T14:04:00.000Z");

/** The ISO instant `seconds` after the fixed clock. */
const inSeconds = (seconds: number): string => new Date(NOW + seconds * 1000).toISOString();

const context = (overrides: Partial<AwsViewContext> = {}): AwsViewContext => ({
  nowMs: NOW,
  formatTime: (iso) => iso.slice(11, 16),
  changing: null,
  ...overrides,
});

const entry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status: "signed-out",
  expiresAt: null,
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});

const flow = (overrides: Partial<DesktopAwsFlow> = {}): DesktopAwsFlow => ({
  sessionId: "acme",
  step: "working",
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  ...overrides,
});

const state = (overrides: Partial<DesktopAwsState> = {}): DesktopAwsState => ({
  status: "idle",
  sessions: [],
  importable: [],
  flow: null,
  problem: null,
  ...overrides,
});

const firstSession = (input: DesktopAwsState, ctx = context()) => {
  const view = mapAwsState(input, ctx);
  const [session] = view?.sessions ?? [];
  if (session === undefined) throw new Error("expected one mapped session");
  return session;
};

describe("mapAwsState", () => {
  it("draws nothing while the feature is disabled in the desktop", () => {
    expect(mapAwsState(state({ status: "disabled" }), context())).toBeNull();
  });

  it("maps no session at all to an empty table and the regions the form offers", () => {
    const view = mapAwsState(state(), context());
    expect(view?.sessions).toEqual([]);
    expect(view?.importable).toEqual([]);
    expect(view?.regions).toEqual(AWS_REGIONS);
    expect(AWS_REGIONS).toContain("sa-east-1");
    expect(AWS_REGIONS).toContain("us-east-1");
  });

  it("keeps the region of a session the list does not offer, once and sorted in", () => {
    const view = mapAwsState(
      state({
        sessions: [
          entry({ setup: { startUrl: "https://acme.awsapps.com/start", region: "xx-test-9" } }),
        ],
      }),
      context(),
    );
    expect(view?.regions.filter((region) => region === "xx-test-9")).toHaveLength(1);
  });

  it("names the session after the contract's id and keeps its URL and region", () => {
    const session = firstSession(state({ sessions: [entry()] }));
    expect(session).toMatchObject({
      name: "acme",
      startUrl: "https://acme.awsapps.com/start",
      region: "sa-east-1",
      account: null,
      openTunnels: 0,
    });
  });

  describe("State 20, signed out", () => {
    it("is No session, with the URL and region kept and no account", () => {
      const session = firstSession(state({ sessions: [entry({ status: "signed-out" })] }));
      expect(session.state).toEqual({ kind: "no-session" });
      expect(session.account).toBeNull();
    });

    it.each([
      "cancelled",
      "busy",
      "session-exists",
      "too-many-sessions",
      "unknown-session",
    ] as const)("does not show a %s problem as a sign-in error", (problem) => {
      const session = firstSession(state({ sessions: [entry({ problem })] }));
      expect(session.state).toEqual({ kind: "no-session" });
    });
  });

  describe("State 21, error", () => {
    it.each([
      ["denied", "denied"],
      ["expired", "code-expired"],
      ["failed", "failed"],
      ["unknown-selection", "failed"],
    ] as const satisfies readonly (readonly [DesktopAwsProblem, string])[])(
      "maps the %s problem of a signed-out session to the %s cause",
      (problem, cause) => {
        const session = firstSession(state({ sessions: [entry({ problem })] }));
        expect(session.state).toEqual({ kind: "error", cause });
      },
    );
  });

  describe("State 17, signed in", () => {
    const valid = (overrides: Partial<DesktopAwsSessionEntry> = {}) =>
      entry({ status: "valid", expiresAt: "2026-12-19T22:02:00.000Z", ...overrides });

    it("shows the expiry time and the time left, with the account name and the role", () => {
      const session = firstSession(
        state({
          sessions: [
            valid({
              activeProfile: {
                accountId: "123456789012",
                roleName: "AdministratorAccess",
                accountName: "acme-producao",
              },
            }),
          ],
        }),
      );
      expect(session.state).toEqual({
        kind: "valid",
        expiresAtTime: "22:02",
        expiresIn: "7 h 58 min",
      });
      expect(session.account).toEqual({ name: "acme-producao", role: "AdministratorAccess" });
    });

    it("falls back to the account id when the contract carries no account name", () => {
      const session = firstSession(
        state({
          sessions: [
            valid({
              activeProfile: { accountId: "123456789012", roleName: "AdministratorAccess" },
            }),
          ],
        }),
      );
      expect(session.account).toEqual({ name: "123456789012", role: "AdministratorAccess" });
    });

    it("shows no account while no role is active", () => {
      expect(firstSession(state({ sessions: [valid()] })).account).toBeNull();
    });

    it("treats a valid session without an expiry as signed out, never as a time of 'null'", () => {
      const session = firstSession(state({ sessions: [valid({ expiresAt: null })] }));
      expect(session.state).toEqual({ kind: "no-session" });
    });
  });

  describe("State 18, expired", () => {
    it("shows when it expired and no account", () => {
      const session = firstSession(
        state({ sessions: [entry({ status: "expired", expiresAt: "2026-12-19T12:15:00.000Z" })] }),
      );
      expect(session.state).toEqual({ kind: "expired", expiredAtTime: "12:15" });
      expect(session.account).toBeNull();
    });

    it("keeps Expired over a problem left from an earlier attempt", () => {
      const session = firstSession(
        state({
          sessions: [
            entry({ status: "expired", expiresAt: "2026-12-19T12:15:00.000Z", problem: "denied" }),
          ],
        }),
      );
      expect(session.state.kind).toBe("expired");
    });
  });

  describe("State 14c, storage unavailable", () => {
    it("is Not saved, still showing the expiry and the account in use", () => {
      const session = firstSession(
        state({
          sessions: [
            entry({
              status: "storage-unavailable",
              problem: "storage-unavailable",
              expiresAt: "2026-12-19T22:02:00.000Z",
              activeProfile: { accountId: "123456789012", roleName: "Admin", accountName: "acme" },
            }),
          ],
        }),
      );
      expect(session.state).toEqual({
        kind: "not-saved",
        expiresAtTime: "22:02",
        expiresIn: "7 h 58 min",
      });
      expect(session.account).toEqual({ name: "acme", role: "Admin" });
    });
  });

  describe("State 15, the device code", () => {
    const signingIn = (overrides: Partial<DesktopAwsFlow> = {}) =>
      state({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow({
          step: "device-code",
          deviceCode: {
            userCode: "ABCD-EFGH",
            verificationUri: "https://device.sso.sa-east-1.amazonaws.com/",
            expiresAt: inSeconds(582),
          },
          ...overrides,
        }),
      });

    const deviceCode = (expiresAt: string) => ({
      userCode: "ABCD-EFGH",
      verificationUri: "https://device.sso.sa-east-1.amazonaws.com/",
      expiresAt,
    });

    it("shows the code and counts down to the instant the desktop says it expires", () => {
      const session = firstSession(signingIn());
      expect(session.state).toEqual({
        kind: "signing-in",
        userCode: "ABCD-EFGH",
        codeRemaining: "9:42",
      });
    });

    it("counts the time left, not the time since the code was first seen", () => {
      const session = firstSession(
        signingIn({ deviceCode: deviceCode(inSeconds(90)) }),
        context({ nowMs: NOW + 30_000 }),
      );
      expect(session.state).toMatchObject({ codeRemaining: "1:00" });
    });

    it("stops the countdown at zero once the code has expired", () => {
      const session = firstSession(signingIn({ deviceCode: deviceCode(inSeconds(-5)) }));
      expect(session.state).toMatchObject({ codeRemaining: "0:00" });
    });

    it("reads an expiry it cannot parse as already expired", () => {
      const session = firstSession(signingIn({ deviceCode: deviceCode("not a date") }));
      expect(session.state).toMatchObject({ codeRemaining: "0:00" });
    });
  });

  describe("State 16, choosing the account and the role", () => {
    const choosing = (overrides: Partial<DesktopAwsFlow>) =>
      state({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow(overrides),
      });

    it("shows both lists loading while AWS is still being asked", () => {
      expect(firstSession(choosing({ step: "working" })).state).toEqual({
        kind: "choosing",
        accounts: null,
        roles: null,
        selectedAccountId: null,
      });
    });

    it("lists the accounts with their names before one is picked", () => {
      const session = firstSession(
        choosing({
          step: "choosing-account",
          accounts: [
            { accountId: "123456789012", accountName: "acme-producao" },
            { accountId: "210987654321", accountName: "" },
          ],
        }),
      );
      expect(session.state).toEqual({
        kind: "choosing",
        accounts: [
          { id: "123456789012", name: "acme-producao" },
          { id: "210987654321", name: "210987654321" },
        ],
        roles: [],
        selectedAccountId: null,
      });
    });

    it("lists the roles of the picked account", () => {
      const session = firstSession(
        choosing({
          step: "choosing-role",
          accounts: [{ accountId: "123456789012", accountName: "acme-producao" }],
          selectedAccountId: "123456789012",
          roles: ["AdministratorAccess", "ReadOnlyAccess"],
        }),
      );
      expect(session.state).toEqual({
        kind: "choosing",
        accounts: [{ id: "123456789012", name: "acme-producao" }],
        roles: ["AdministratorAccess", "ReadOnlyAccess"],
        selectedAccountId: "123456789012",
      });
    });

    it("leaves another session's row alone while one session signs in", () => {
      const view = mapAwsState(
        state({
          status: "signing-in",
          sessions: [
            entry({ id: "beta", status: "valid", expiresAt: "2026-12-19T22:02:00.000Z" }),
            entry({ status: "signing-in" }),
          ],
          flow: flow({ step: "choosing-account" }),
        }),
        context(),
      );
      expect(view?.sessions.map((session) => session.state.kind)).toEqual(["valid", "choosing"]);
    });
  });

  describe("Change account or role, without signing in again", () => {
    const profiles = [
      { name: "acme-producao / Admin", accountId: "123456789012", roleName: "Admin" },
      { name: "acme-producao / ReadOnly", accountId: "123456789012", roleName: "ReadOnly" },
      { name: "sandbox / Admin", accountId: "210987654321", roleName: "Admin" },
    ];
    const signedIn = entry({
      status: "valid",
      expiresAt: "2026-12-19T22:02:00.000Z",
      profiles,
      activeProfile: { accountId: "123456789012", roleName: "Admin", accountName: "acme-producao" },
    });

    it("offers the accounts and roles the session already knows, named when the name is known", () => {
      const session = firstSession(
        state({ sessions: [signedIn] }),
        context({ changing: { sessionId: "acme", accountId: null } }),
      );
      expect(session.state).toEqual({
        kind: "choosing",
        accounts: [
          { id: "123456789012", name: "acme-producao" },
          { id: "210987654321", name: "sandbox" },
        ],
        roles: [],
        selectedAccountId: null,
      });
    });

    it("names an account after its profile when the contract carries no account name", () => {
      const accountsOf = (profileList: DesktopAwsSessionEntry["profiles"]) => {
        const session = firstSession(
          state({
            sessions: [
              entry({
                status: "valid",
                expiresAt: "2026-12-19T22:02:00.000Z",
                profiles: profileList,
              }),
            ],
          }),
          context({ changing: { sessionId: "acme", accountId: null } }),
        );
        return session.state.kind === "choosing" ? session.state.accounts : null;
      };
      expect(
        accountsOf([
          { name: "acme-producao / Admin", accountId: "123456789012", roleName: "Admin" },
          { name: "Loja / Matriz / ReadOnly", accountId: "210987654321", roleName: "ReadOnly" },
          { name: "work", accountId: "111111111111", roleName: "Admin" },
          { name: "333333333333 / Admin", accountId: "333333333333", roleName: "Admin" },
          { name: " / Admin", accountId: "444444444444", roleName: "Admin" },
        ]),
      ).toEqual([
        { id: "123456789012", name: "acme-producao" },
        { id: "210987654321", name: "Loja / Matriz" },
        { id: "111111111111", name: "work" },
        { id: "333333333333", name: "333333333333" },
        { id: "444444444444", name: "444444444444" },
      ]);
    });

    it("prefers the account name AWS listed over the one in a profile name", () => {
      const session = firstSession(
        state({
          sessions: [
            entry({
              status: "valid",
              expiresAt: "2026-12-19T22:02:00.000Z",
              profiles: [
                { name: "old-name / Admin", accountId: "123456789012", roleName: "Admin" },
              ],
              activeProfile: {
                accountId: "123456789012",
                roleName: "Admin",
                accountName: "acme-producao",
              },
            }),
          ],
        }),
        context({ changing: { sessionId: "acme", accountId: null } }),
      );
      expect(session.state).toMatchObject({
        accounts: [{ id: "123456789012", name: "acme-producao" }],
      });
    });

    it("lists only the roles of the picked account", () => {
      const session = firstSession(
        state({ sessions: [signedIn] }),
        context({ changing: { sessionId: "acme", accountId: "123456789012" } }),
      );
      expect(session.state).toMatchObject({
        roles: ["Admin", "ReadOnly"],
        selectedAccountId: "123456789012",
      });
    });

    it("applies only to the session being changed and only while it is signed in", () => {
      const expiredOne = entry({ status: "expired", expiresAt: "2026-12-19T12:15:00.000Z" });
      expect(
        firstSession(
          state({ sessions: [expiredOne] }),
          context({ changing: { sessionId: "acme", accountId: null } }),
        ).state.kind,
      ).toBe("expired");
      expect(
        firstSession(
          state({ sessions: [signedIn] }),
          context({ changing: { sessionId: "other", accountId: null } }),
        ).state.kind,
      ).toBe("valid");
    });
  });

  describe("State 14b, sessions found in ~/.aws/config", () => {
    it("lists each by name and region, and offers them even when sessions exist", () => {
      const view = mapAwsState(
        state({
          sessions: [entry()],
          importable: [
            {
              name: "corp",
              startUrl: "https://corp.awsapps.com/start",
              region: "eu-west-1",
              profiles: [{ name: "corp-prod", accountId: "111111111111", roleName: "Admin" }],
            },
          ],
        }),
        context(),
      );
      expect(view?.importable).toEqual([{ name: "corp", region: "eu-west-1" }]);
    });
  });
});

describe("followSignedInSessions", () => {
  const signedIn = (id = "acme") => entry({ id, status: "valid", expiresAt: inSeconds(3600) });
  const seen = (...ids: string[]): ReadonlySet<string> => new Set(ids);

  it("remembers the sessions seen signed in, whatever kind of signed in", () => {
    const next = followSignedInSessions(
      null,
      state({
        sessions: [
          signedIn("a"),
          entry({ id: "b", status: "storage-unavailable" }),
          entry({ id: "c", status: "expired" }),
          entry({ id: "d" }),
        ],
      }),
    );
    expect([...next.signedIn].toSorted()).toEqual(["a", "b", "c"]);
  });

  it("confirms a remembered session seen signed out, and forgets it", () => {
    const next = followSignedInSessions(seen("acme"), state({ sessions: [entry()] }));
    expect(next).toEqual({ signedIn: new Set(), signedOut: true });
  });

  it("confirms nothing on the first state, even when it is signed out", () => {
    const next = followSignedInSessions(null, state({ sessions: [entry()] }));
    expect(next.signedOut).toBe(false);
  });

  it("leaves the memory unchanged while the session signs in", () => {
    const signingIn = state({ sessions: [entry({ status: "signing-in" })] });
    expect(followSignedInSessions(seen("acme"), signingIn)).toEqual({
      signedIn: seen("acme"),
      signedOut: false,
    });
    expect(followSignedInSessions(seen(), signingIn)).toEqual({
      signedIn: seen(),
      signedOut: false,
    });
  });

  it("forgets a session that ends signed out with a problem, without confirming it", () => {
    const failed = state({ sessions: [entry({ problem: "failed" })] });
    expect(followSignedInSessions(seen("acme"), failed)).toEqual({
      signedIn: seen(),
      signedOut: false,
    });
  });

  it("confirms nothing when the state itself carries a problem", () => {
    const refused = state({ sessions: [entry()], problem: "busy" });
    expect(followSignedInSessions(seen("acme"), refused)).toEqual({
      signedIn: seen(),
      signedOut: false,
    });
  });

  it("forgets a removed session without confirming it", () => {
    expect(followSignedInSessions(seen("acme"), state())).toEqual({
      signedIn: seen(),
      signedOut: false,
    });
  });

  it("does not confirm a session that was never seen signed in", () => {
    expect(followSignedInSessions(seen("other"), state({ sessions: [entry()] })).signedOut).toBe(
      false,
    );
  });
});
