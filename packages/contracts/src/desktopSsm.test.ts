import { describe, expect, it } from "vite-plus/test";

import { isAwsSessionExpiring } from "./desktopSsm.ts";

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
