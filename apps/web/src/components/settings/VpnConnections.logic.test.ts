import {
  DesktopVpnProfileId,
  EnvironmentId,
  type DesktopVpnConnection,
  type DesktopVpnImportReason,
  type DesktopVpnProfileEntry,
  type DesktopVpnReason,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { VpnErrorCause } from "./connectionsView";
import { mapVpnState, UNREADABLE_VPN_VIEW, type VpnViewContext } from "./VpnConnections.logic";

const NOW = Date.parse("2026-12-19T14:14:00.000Z");

const context = (overrides: Partial<VpnViewContext> = {}): VpnViewContext => ({
  nowMs: NOW,
  formatTime: (iso) => iso.slice(11, 16),
  formatDate: (iso) => iso.slice(0, 10),
  environments: [],
  bindings: [],
  importing: false,
  answering: [],
  usernames: {},
  ...overrides,
});

const entry = (
  connection: DesktopVpnConnection = { phase: "disconnected" },
  overrides: Partial<DesktopVpnProfileEntry> = {},
): DesktopVpnProfileEntry => ({
  id: DesktopVpnProfileId.make("empresa-prod"),
  name: "Empresa Prod",
  fileName: "empresa-prod.ovpn",
  importedAt: "2026-12-18T12:00:00.000Z",
  federated: false,
  needsCredentials: true,
  credentials: "ask",
  credentialsStored: false,
  connection,
  ...overrides,
});

const state = (overrides: Partial<DesktopVpnState> = {}): DesktopVpnState => ({
  status: "ready",
  helper: "approved",
  profiles: [entry()],
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
  ...overrides,
});

const only = (input: DesktopVpnState, ctx = context()) => {
  const [profile] = mapVpnState(input, ctx)?.profiles ?? [];
  if (profile === undefined) throw new Error("expected one mapped profile");
  return profile;
};
const phaseOf = (connection: DesktopVpnConnection) =>
  only(state({ profiles: [entry(connection)] }));

describe("mapVpnState section", () => {
  it("draws nothing before the desktop answers or while the module is disabled", () => {
    expect(mapVpnState(null, context())).toBeNull();
    expect(mapVpnState(state({ status: "disabled" }), context())).toBeNull();
  });

  it("is State 13 on an unsupported platform", () => {
    expect(mapVpnState(state({ status: "unsupported", profiles: [] }), context())?.platform).toBe(
      "unsupported",
    );
    expect(mapVpnState(state(), context())?.platform).toBe("supported");
  });

  it("keys a profile by id and formats its import date", () => {
    const profile = only(state());
    expect(profile).toMatchObject({
      id: "empresa-prod",
      name: "Empresa Prod",
      file: "empresa-prod.ovpn",
      importedOn: "2026-12-18",
      phase: "idle",
      prompt: null,
      error: null,
    });
  });

  it("warns about the helper only while approval is pending", () => {
    for (const [status, expected] of [
      ["approval-pending", "pending"],
      ["not-installed", "approved"],
      ["unknown", "approved"],
      ["approved", "approved"],
    ] as const) {
      expect(mapVpnState(state({ helper: status }), context())?.helper).toBe(expected);
    }
  });

  it("shows the unreadable view, not an empty list, when the storage cannot be read", () => {
    expect(mapVpnState(state({ profiles: [], problem: "storage-unavailable" }), context())).toEqual(
      UNREADABLE_VPN_VIEW,
    );
  });

  it("keeps the profiles it has when a save failed", () => {
    const view = mapVpnState(state({ problem: "storage-unavailable" }), context());
    expect(view?.unreadable).toBe(false);
    expect(view?.profiles).toHaveLength(1);
  });

  it("lists no profile, and is not unreadable, when nothing is stored and nothing is wrong", () => {
    const view = mapVpnState(state({ profiles: [], problem: null }), context());
    expect(view?.unreadable).toBe(false);
    expect(view?.profiles).toEqual([]);
  });

  it("is importing while the picker is open", () => {
    expect(mapVpnState(state(), context({ importing: true }))?.importing).toBe(true);
    expect(mapVpnState(state(), context())?.importing).toBe(false);
  });

  it("lists only the environments both lists know, with the profile they are linked to", () => {
    const a = EnvironmentId.make("env-a");
    const b = EnvironmentId.make("env-b");
    const c = EnvironmentId.make("env-c");
    const view = mapVpnState(
      state({
        environments: [
          { environmentId: a, label: "A" },
          { environmentId: b, label: "B" },
        ],
      }),
      context({
        environments: [
          { environmentId: a, label: "Workstation" },
          { environmentId: c, label: "Only here" },
        ],
        bindings: [
          { environmentId: a, profileName: "Empresa Prod" },
          { environmentId: b, profileName: "Empresa Prod" },
        ],
      }),
    );
    expect(view?.environments).toEqual([
      { environmentId: "env-a", label: "Workstation", profileName: "Empresa Prod" },
    ]);
  });

  it("shows no link to a profile that is gone", () => {
    const a = EnvironmentId.make("env-a");
    const view = mapVpnState(
      state({ environments: [{ environmentId: a, label: "A" }] }),
      context({
        environments: [{ environmentId: a, label: "A" }],
        bindings: [{ environmentId: a, profileName: "Removed" }],
      }),
    );
    expect(view?.environments[0]?.profileName).toBeNull();
  });
});

describe("mapVpnState phases", () => {
  it("maps a plain connect to connecting", () => {
    expect(phaseOf({ phase: "connecting" }).phase).toBe("connecting");
  });

  it("reads awaiting-input as connecting with the prompt, and flags a pending answer", () => {
    const prompt = { kind: "auth", challenge: "Enter the code", echo: true } as const;
    const connection: DesktopVpnConnection = { phase: "awaiting-input", prompt };
    expect(phaseOf(connection)).toMatchObject({ phase: "connecting", prompt, answering: false });
    const answering = only(
      state({ profiles: [entry(connection)] }),
      context({ answering: ["empresa-prod"] }),
    );
    expect(answering.answering).toBe(true);
  });

  it("is State 6b while waiting for the browser", () => {
    expect(phaseOf({ phase: "awaiting-browser" }).phase).toBe("waiting-for-browser");
  });

  it("gives the connected row its time and span, and no address when none was read", () => {
    const since = "2026-12-19T14:02:00.000Z";
    expect(phaseOf({ phase: "connected", ip: "10.8.0.14", since }).connected).toEqual({
      ip: "10.8.0.14",
      sinceTime: "14:02",
      sinceSpan: "12 min",
    });
    expect(phaseOf({ phase: "connected", ip: null, since }).connected?.ip).toBeNull();
  });

  it("gives the reconnecting row the time the link dropped, without attempts", () => {
    const view = phaseOf({ phase: "reconnecting", since: "2026-12-19T14:10:00.000Z" });
    expect(view.phase).toBe("reconnecting");
    expect(view.reconnecting).toEqual({ droppedAtTime: "14:10" });
  });

  it("maps disconnecting", () => {
    expect(phaseOf({ phase: "disconnecting" }).phase).toBe("disconnecting");
  });

  it("returns to idle with the browser warning, never an error, when the sign-in did not finish", () => {
    for (const reason of [
      "federated_unavailable",
      "sign_in_port_busy",
      "sign_in_timed_out",
      "sign_in_refused",
    ] as const) {
      for (const dropped of [undefined, true]) {
        const connection: DesktopVpnConnection =
          dropped === undefined ? { phase: "error", reason } : { phase: "error", reason, dropped };
        expect(phaseOf(connection)).toMatchObject({
          phase: "idle",
          error: null,
          browserSignInNotFinished: true,
        });
      }
    }
  });
});

describe("mapVpnState error causes", () => {
  const cause = (reason: DesktopVpnReason, dropped?: boolean): VpnErrorCause | null => {
    const connection: DesktopVpnConnection =
      dropped === undefined ? { phase: "error", reason } : { phase: "error", reason, dropped };
    return phaseOf(connection).error;
  };

  it("reads refused credentials even when the link had dropped", () => {
    expect(cause("auth_failed")).toBe("credentials-refused");
    expect(cause("auth_failed", true)).toBe("credentials-refused");
  });

  it("reads a dropped link as connection lost", () => {
    expect(cause("engine_exited", true)).toBe("connection-lost");
    expect(cause("management_timeout", true)).toBe("connection-lost");
  });

  it("reads a refused profile as its own cause", () => {
    expect(cause("invalid_profile")).toBe("invalid-profile");
  });

  it("#1014/AC-2 reads a helper handover as its own cause, and keeps an engine that still runs", () => {
    expect(cause("helper_replaced")).toBe("helper-replaced");
    expect(cause("helper_replaced", true)).toBe("helper-replaced");
    expect(
      phaseOf({ phase: "error", reason: "helper_replaced", engineRunning: true }).engineRunning,
    ).toBe(true);
    expect(phaseOf({ phase: "error", reason: "internal" }).engineRunning).toBe(false);
  });

  it("reads every other reason as the engine not starting", () => {
    const rest: readonly DesktopVpnReason[] = [
      "engine_fatal",
      "engine_exited",
      "management_timeout",
      "management_unavailable",
      "unauthorized",
      "busy",
      "not_running",
      "no_prompt",
      "invalid_answer",
      "engine_unavailable",
      "too_many_connections",
      "internal",
      "helper_unreachable",
      "unknown",
    ];
    for (const reason of rest) expect(cause(reason)).toBe("engine-failed");
  });

  it("shows an error phase for every cause", () => {
    expect(phaseOf({ phase: "error", reason: "internal" }).phase).toBe("error");
  });
});

describe("mapVpnState refused imports", () => {
  const refusal = (reason: DesktopVpnImportReason, subject: string | null = null) =>
    mapVpnState(
      state({ profiles: [], importRefusal: { fileName: "novo.ovpn", reason, subject } }),
      context(),
    )?.invalidImport;

  it("names the file and the reason", () => {
    expect(refusal("no-server")).toEqual({ file: "novo.ovpn", reason: { kind: "no-server" } });
    expect(refusal("not-a-profile")?.reason).toEqual({ kind: "not-a-profile" });
    expect(refusal("too-large")?.reason).toEqual({ kind: "too-large" });
  });

  it("carries the directive, or the profile name of a duplicate", () => {
    expect(refusal("external-files", "ca")?.reason).toEqual({
      kind: "external-files",
      directive: "ca",
    });
    expect(refusal("runs-commands", "up")?.reason).toEqual({
      kind: "runs-commands",
      directive: "up",
    });
    expect(refusal("unsupported-directive", "dev-node")?.reason).toEqual({
      kind: "unsupported-directive",
      directive: "dev-node",
    });
    expect(refusal("duplicate", "Empresa Prod")?.reason).toEqual({
      kind: "duplicate",
      name: "Empresa Prod",
    });
  });

  it("keeps a null subject null", () => {
    expect(refusal("external-files")?.reason).toEqual({ kind: "external-files", directive: null });
    expect(refusal("runs-commands")?.reason).toEqual({ kind: "runs-commands", directive: null });
    expect(refusal("unsupported-directive")?.reason).toEqual({
      kind: "unsupported-directive",
      directive: null,
    });
    expect(refusal("duplicate")?.reason).toEqual({ kind: "duplicate", name: null });
  });

  it("maps the limit and the storage failure", () => {
    expect(refusal("too-many-profiles")?.reason).toEqual({ kind: "too-many-profiles", max: 64 });
    expect(refusal("storage-unavailable")?.reason).toEqual({ kind: "storage-unavailable" });
  });

  it("has no refusal when the desktop reports none", () => {
    expect(mapVpnState(state(), context())?.invalidImport).toBeNull();
  });
});

describe("mapVpnState retry", () => {
  const failed: DesktopVpnConnection = { phase: "error", reason: "engine_exited" };

  it("marks the connect on its way to the desktop as pending (#932/AC-2)", () => {
    const profile = only(
      state({ profiles: [entry(failed)] }),
      context({ connecting: ["empresa-prod"] }),
    );
    expect(profile.connectPending).toBe(true);
    expect(only(state({ profiles: [entry(failed)] })).connectPending).toBe(false);
  });

  it("shows the time of the last attempt on a failed profile only (#932/AC-2)", () => {
    const attemptedAt = { "empresa-prod": "2026-12-19T14:10:00.000Z" };
    expect(
      only(state({ profiles: [entry(failed)] }), context({ attemptedAt })).lastAttemptTime,
    ).toBe("14:10");
    expect(
      only(state({ profiles: [entry({ phase: "connecting" })] }), context({ attemptedAt }))
        .lastAttemptTime,
    ).toBeNull();
    expect(only(state({ profiles: [entry(failed)] })).lastAttemptTime).toBeNull();
  });
});
