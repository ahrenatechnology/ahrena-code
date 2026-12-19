import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  DESKTOP_VPN_MAX_PROFILE_BYTES,
  DesktopVpnAction,
  DesktopVpnState,
  type DesktopVpnState as State,
} from "./desktopVpn.ts";

const decodeAction = Schema.decodeUnknownOption(DesktopVpnAction);
const decodeState = Schema.decodeUnknownOption(DesktopVpnState);

const profile = {
  id: "work",
  name: "work",
  fileName: "work.ovpn",
  importedAt: "2026-12-19T14:02:00.000Z",
  federated: false,
  needsCredentials: true,
  credentials: "ask",
  credentialsStored: false,
  connection: { phase: "disconnected" },
} as const;
const state: State = {
  status: "ready",
  helper: "approved",
  profiles: [profile],
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
};

describe("desktop VPN actions", () => {
  it("#443/AC-2 accept every action, each profile action carrying a profile id", () => {
    const accepted = [
      { action: "import", fileName: "work.ovpn", content: "client\nremote a 1194\n" },
      { action: "remove", profileId: "work" },
      { action: "connect", profileId: "work" },
      { action: "disconnect", profileId: "work" },
      { action: "answer", profileId: "work", username: "u", password: "p", remember: false },
      { action: "set-credential-mode", profileId: "work", mode: "stored" },
      { action: "forget-credentials", profileId: "work" },
      { action: "check-helper" },
      { action: "open-helper-settings" },
    ];
    for (const action of accepted) expect(decodeAction(action)._tag).toBe("Some");
  });

  it("#443/AC-1 refuse an action with no profile id, an unknown one, and an oversized profile", () => {
    const refused = [
      { action: "connect" },
      { action: "connect", profileId: "../etc/passwd" },
      { action: "run", profileId: "work" },
      { action: "import", fileName: "", content: "x" },
      {
        action: "import",
        fileName: "work.ovpn",
        content: "x".repeat(DESKTOP_VPN_MAX_PROFILE_BYTES + 1),
      },
    ];
    for (const action of refused) expect(decodeAction(action)._tag).toBe("None");
  });
});

describe("desktop VPN state", () => {
  it("#443/AC-2 carry every connection phase", () => {
    const phases = [
      { phase: "disconnected" },
      { phase: "connecting" },
      {
        phase: "awaiting-input",
        prompt: { kind: "auth", challenge: "Enter the code", echo: true },
      },
      { phase: "awaiting-browser" },
      { phase: "connected", ip: "10.8.0.14", since: "2026-12-19T14:02:00.000Z" },
      { phase: "reconnecting", since: "2026-12-19T14:10:00.000Z" },
      { phase: "disconnecting" },
      { phase: "error", reason: "auth_failed" },
    ];
    for (const connection of phases) {
      const next = { ...state, profiles: [{ ...profile, connection }] };
      expect(decodeState(next)._tag).toBe("Some");
    }
  });

  it("#443/AC-3 refuse an error reason outside the closed list, so no helper text reaches the screen", () => {
    const next = {
      ...state,
      profiles: [{ ...profile, connection: { phase: "error", reason: "the engine said: bad" } }],
    };
    expect(decodeState(next)._tag).toBe("None");
  });

  it("#443/AC-1 mark a federated profile in the model", () => {
    const next = { ...state, profiles: [{ ...profile, federated: true, needsCredentials: false }] };
    expect(decodeState(next)._tag).toBe("Some");
  });
});
