import { describe, expect, it } from "vite-plus/test";

import type { SsmConnectionDraft, SsmConnectionView, SsmImportHost } from "./connectionsView";
import {
  draftFromConnection,
  draftFromImportedHost,
  validateSsmDraft,
} from "./SsmSettingsSection.logic";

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
    identityFile: null,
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

  it("holds the draft to what the contract accepts: ids, names, users, labels and duplicates", () => {
    const invalid = (changes: Partial<SsmConnectionDraft>) =>
      validateSsmDraft({ ...draft, ...changes }, others, null);
    expect(invalid({ machine: "i-xyz" }).errors.machine).toBe("machine");
    expect(invalid({ machine: "i-0a1b2c3d" }).valid).toBe(true);
    expect(invalid({ machine: "mi-0a1b2c3d4e5f67890" }).valid).toBe(true);
    expect(invalid({ machine: "i-0A1B2C3D4E5F67890" }).errors.machine).toBe("machine");
    expect(invalid({ name: "a".repeat(65) }).errors.name).toBe("required");
    expect(invalid({ name: "tab\there" }).errors.name).toBe("required");
    expect(invalid({ user: "-oProxyCommand=x" }).errors.user).toBe("required");
    expect(invalid({ user: "a".repeat(33) }).errors.user).toBe("required");
    expect(
      invalid({ forwards: [{ localPort: "14720", remotePort: "4720", label: "x".repeat(65) }] })
        .valid,
    ).toBe(false);
    const twice = invalid({
      forwards: [
        { localPort: "14720", remotePort: "4720", label: "" },
        { localPort: "14720", remotePort: "22", label: "" },
      ],
    });
    expect(twice.errors.forwards).toEqual([{}, { localPort: "duplicate" }]);
    const tooMany = invalid({
      forwards: Array.from({ length: 65 }, (_, n) => ({
        localPort: String(20_000 + n),
        remotePort: "22",
        label: "",
      })),
    });
    expect(tooMany.valid).toBe(false);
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
    skippedForwards: 0,
    identityFile: "/home/me/.ssh/id_ed25519",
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
      identityFile: "/home/me/.ssh/id_ed25519",
    });
  });
});

describe("draftFromConnection", () => {
  const saved: SsmConnectionView = {
    id: "workstation",
    origin: "saved",
    name: "Workstation",
    kind: "ssh-over-ssm",
    state: "stopped",
    sinceTime: null,
    upSpan: null,
    session: { state: "valid", name: "acme", time: { phrase: "expires", atTime: "22:02" } },
    ports: [{ localPort: 14720, remotePort: 4720, label: "Ahrena Code", state: "outside-tunnel" }],
    saved: {
      forwards: [{ localPort: 14720, remotePort: 4720, label: "Ahrena Code" }],
      remotePort: null,
    },
    tunnelRunning: false,
    tunnelEnded: false,
    stopNotFinished: false,
    stopBlockedBy: null,
    portsRead: null,
    reason: null,
    job: null,
    signIn: null,
    signInNotFinished: false,
    actions: { start: true, stop: false, reconnect: false, loginAndStart: false },
    proxyCommandLine: null,
    serverPortMove: null,
    machine: "i-0a1b2c3d4e5f67890",
    region: "sa-east-1",
    user: "ubuntu",
    identityFile: "/home/me/.ssh/id_ed25519",
  };

  it("keeps the labels and the identity file the form has no field for", () => {
    expect(draftFromConnection(saved)).toMatchObject({
      session: "acme",
      forwards: [{ localPort: "14720", remotePort: "4720", label: "Ahrena Code" }],
      identityFile: "/home/me/.ssh/id_ed25519",
    });
  });

  it("fills the form from what is saved, not from the ports a running tunnel started with", () => {
    const edited: SsmConnectionView = {
      ...saved,
      state: "up",
      tunnelRunning: true,
      tunnelEnded: false,
      stopNotFinished: false,
      ports: [{ localPort: 14000, remotePort: 4000, label: "Old", state: "responding" }],
      saved: {
        forwards: [{ localPort: 15000, remotePort: 5000, label: "New" }],
        remotePort: null,
      },
    };
    expect(draftFromConnection(edited).forwards).toEqual([
      { localPort: "15000", remotePort: "5000", label: "New" },
    ]);
    const forwarded: SsmConnectionView = {
      ...edited,
      kind: "port-forward",
      ports: [{ localPort: 51234, remotePort: 9999, label: null, state: "responding" }],
      saved: { forwards: [], remotePort: 8080 },
    };
    expect(draftFromConnection(forwarded)).toMatchObject({ forwards: [], remotePort: "8080" });
  });

  it("starts a forwarded port without a Mac side and a removed session without a name", () => {
    const forwarded: SsmConnectionView = {
      ...saved,
      kind: "port-forward",
      user: null,
      identityFile: null,
      session: { state: "removed", name: "acme", time: null },
      ports: [{ localPort: null, remotePort: 8080, label: null, state: "outside-tunnel" }],
      saved: { forwards: [], remotePort: 8080 },
    };
    expect(draftFromConnection(forwarded)).toMatchObject({
      session: "",
      forwards: [],
      remotePort: "8080",
      identityFile: null,
    });
  });
});
