import { describe, expect, it } from "vite-plus/test";

import type { SsmConnectionDraft, SsmImportHost, SsmState } from "./connectionsView";
import {
  draftFromImportedHost,
  selectSsmReason,
  sessionNeedsSignIn,
  ssmActionsFor,
  validateSsmDraft,
} from "./SsmSettingsSection.logic";

describe("ssmActionsFor", () => {
  const base = {
    start: false,
    stop: false,
    reconnect: false,
    loginAndStart: false,
    cancel: false,
  };
  it.each<[SsmState, boolean, Partial<typeof base>]>([
    ["up", false, { stop: true, reconnect: true }],
    ["up", true, { stop: true, reconnect: true }],
    ["down", false, { start: true, reconnect: true }],
    ["down", true, { start: false, reconnect: true, loginAndStart: true }],
    ["failing", false, { start: true, reconnect: true }],
    ["failing", true, { start: false, reconnect: true, loginAndStart: true }],
    ["stopped", false, { start: true }],
    ["stopped", true, { loginAndStart: true }],
    ["starting", false, { cancel: true }],
    ["stopping", true, { cancel: true }],
  ])("%s with a session that needs sign-in=%s", (state, needsSignIn, expected) => {
    expect(ssmActionsFor(state, needsSignIn)).toEqual({ ...base, ...expected });
  });
});

describe("sessionNeedsSignIn", () => {
  it.each([
    [{ state: "valid", name: "acme", expiresAtTime: "22:02" }, false],
    [{ state: "expiring", name: "acme", span: "14 min" }, true],
    [{ state: "expired", name: "acme", expiredAtTime: "03:10", expiredSpan: "5 h" }, true],
    [{ state: "none", name: "acme" }, true],
    [{ state: "error", name: "acme" }, true],
    [{ state: "removed", name: "acme" }, false],
  ] as const)("%j", (cell, expected) => {
    expect(sessionNeedsSignIn(cell)).toBe(expected);
  });
});

describe("selectSsmReason", () => {
  const none = { portHolders: [], record: null, sessionExpired: null };
  it("puts an expired session before everything else", () => {
    const expired = {
      session: "acme",
      expiredAtTime: "03:10",
      expiredSpan: "5 h",
      droppedAtTime: "03:11",
    };
    expect(
      selectSsmReason({
        sessionExpired: expired,
        portHolders: [{ port: 14720, process: "node" }],
        record: { pattern: "target-not-connected", exitCode: 255 },
      }),
    ).toEqual({ kind: "sso-expired", times: expired, fromRecord: false });
  });

  it("puts a port holder before the record of the run", () => {
    expect(
      selectSsmReason({
        ...none,
        portHolders: [{ port: 14720, process: "node" }],
        record: { pattern: "target-not-connected", exitCode: 255 },
      }),
    ).toEqual({ kind: "port-busy", port: 14720, process: "node" });
  });

  it.each([
    ["target-not-connected", { kind: "agent-offline" }],
    ["address-in-use", { kind: "port-busy-record" }],
    ["token-expired", { kind: "sso-expired", times: null, fromRecord: true }],
  ] as const)("reads the %s pattern of the record", (pattern, expected) => {
    expect(selectSsmReason({ ...none, record: { pattern, exitCode: 255 } })).toEqual(expected);
  });

  it("falls back to the exit code, or to the command that did not finish", () => {
    expect(selectSsmReason({ ...none, record: { pattern: null, exitCode: 2 } })).toEqual({
      kind: "exit-code",
      code: 2,
    });
    expect(selectSsmReason({ ...none, record: { pattern: null, exitCode: null } })).toEqual({
      kind: "exit-code",
      code: null,
    });
  });

  it("has no reason when nothing failed", () => {
    expect(selectSsmReason(none)).toBeNull();
  });

  it("cuts a holder's process name at 40 characters", () => {
    const reason = selectSsmReason({
      ...none,
      portHolders: [{ port: 1, process: "x".repeat(50) }],
    });
    expect(reason).toEqual({ kind: "port-busy", port: 1, process: `${"x".repeat(40)}…` });
  });
});

describe("validateSsmDraft", () => {
  const draft: SsmConnectionDraft = {
    name: "Workstation",
    kind: "ssh-over-ssm",
    session: "acme",
    region: "sa-east-1",
    machine: "i-0a1b2c3d4e5f67890",
    user: "ubuntu",
    forwards: [{ localPort: "14720", remotePort: "4720", label: "" }],
    remotePort: "",
  };
  const others = [{ id: "other", name: "api-staging", localPorts: [13000] }];

  it("accepts a complete draft", () => {
    expect(validateSsmDraft(draft, others, null)).toEqual({ valid: true, errors: {} });
  });

  it("asks for a managed machine id, and for ports from 1 to 65535", () => {
    const result = validateSsmDraft(
      {
        ...draft,
        machine: "web-1",
        forwards: [{ localPort: "0", remotePort: "70000", label: "" }],
      },
      others,
      null,
    );
    expect(result.valid).toBe(false);
    expect(result.errors).toMatchObject({
      machine: "machine",
      forwards: [{ localPort: "port", remotePort: "port" }],
    });
  });

  it("names the other connection that holds a local port, but not the one being edited", () => {
    const clash = { ...draft, forwards: [{ localPort: "13000", remotePort: "3000", label: "" }] };
    expect(validateSsmDraft(clash, others, null).errors.forwards).toEqual([
      { localPort: { conflict: "api-staging" } },
    ]);
    expect(validateSsmDraft(clash, others, "other").valid).toBe(true);
  });

  it("asks for the machine port of a port-forward connection, and no user or list", () => {
    const portForward = { ...draft, kind: "port-forward" as const, user: "", forwards: [] };
    expect(validateSsmDraft({ ...portForward, remotePort: "" }, others, null).errors).toEqual({
      remotePort: "port",
    });
    expect(validateSsmDraft({ ...portForward, remotePort: "4720" }, others, null).valid).toBe(true);
  });
});

describe("draftFromImportedHost", () => {
  const host: SsmImportHost = {
    alias: "workstation",
    hostname: "i-0a1b2c3d4e5f67890",
    user: "ubuntu",
    forwards: [
      { localPort: 14720, remotePort: 4720 },
      { localPort: 13000, remotePort: 3000 },
    ],
    skippedLines: [],
  };
  it("fills the machine, the user and every forward, and starts the name as the alias", () => {
    expect(draftFromImportedHost(host, "sa-east-1")).toEqual({
      name: "workstation",
      kind: "ssh-over-ssm",
      session: "",
      region: "sa-east-1",
      machine: "i-0a1b2c3d4e5f67890",
      user: "ubuntu",
      forwards: [
        { localPort: "14720", remotePort: "4720", label: "" },
        { localPort: "13000", remotePort: "3000", label: "" },
      ],
      remotePort: "",
    });
  });
});
