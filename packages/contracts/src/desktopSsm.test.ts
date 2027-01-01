import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DesktopSsmConnectionView, isAwsSessionExpiring } from "./desktopSsm.ts";

const NOW = Date.parse("2026-01-01T10:00:00.000Z");

describe("#771/AC-5 the one rule for the session's time", () => {
  it.each([
    ["2026-01-01T10:15:00.000Z", true],
    ["2026-01-01T10:00:01.000Z", true],
    ["2026-01-01T10:15:01.000Z", false],
    ["2026-01-01T09:59:00.000Z", false],
    [null, false],
  ] as const)("a session ending at %s is expiring: %s", (expiresAt, expected) => {
    expect(isAwsSessionExpiring(expiresAt, NOW)).toBe(expected);
  });
});

describe("#1310 the port move on the SSM connection view", () => {
  const view = {
    config: {
      id: "workstation",
      label: "Workstation",
      kind: "ssh-over-ssm",
      sessionId: "acme",
      region: "sa-east-1",
      targetId: "i-0a1b2c3d4e5f67890",
      sshUser: "ubuntu",
      forwards: [{ localPort: 13773, remotePort: 3773 }],
    },
    state: "down",
    since: null,
    ports: [],
    cloud: { sessionId: "acme", state: "valid", expiresAt: null },
    lastError: null,
    actions: { start: true, stop: false, reconnect: false, loginAndStart: false },
    job: null,
  };
  const decode = Schema.decodeUnknownSync(DesktopSsmConnectionView);

  it("#1306/AC-1 carries the old and the new port of a recorded move", () => {
    const decoded = decode({ ...view, serverPortMove: { from: 3773, to: 3780 } });
    expect(decoded.serverPortMove).toEqual({ from: 3773, to: 3780 });
  });

  it("#1306/AC-1 reads a view from a desktop that sends no move as having none", () => {
    expect(decode(view).serverPortMove).toBeUndefined();
  });
});
