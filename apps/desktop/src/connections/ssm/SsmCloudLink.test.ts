import { assert, describe, it } from "@effect/vitest";
import type { DesktopAwsSessionEntry, DesktopAwsState } from "@t3tools/contracts";

import { cloudLookup, signInVerdict } from "./SsmCloudLink.ts";

const entry = (
  status: DesktopAwsSessionEntry["status"],
  expiresAt: string | null = null,
): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status,
  expiresAt,
  profiles: [],
  activeProfile: { accountId: "111111111111", roleName: "Admin" },
  problem: null,
});
const state = (
  sessions: ReadonlyArray<DesktopAwsSessionEntry>,
  flowFor: string | null = null,
): DesktopAwsState => ({
  status: flowFor === null ? "idle" : "signing-in",
  sessions,
  importable: [],
  flow:
    flowFor === null
      ? null
      : {
          sessionId: flowFor,
          step: "device-code",
          deviceCode: null,
          accounts: [],
          selectedAccountId: null,
          roles: [],
        },
  problem: null,
});
const NOW = Date.parse("2026-01-01T12:00:00.000Z");

describe("#444/AC-4 the linked AWS session as the connection sees it", () => {
  it.each([
    [state([]), "not-found", false],
    [state([entry("storage-unavailable")]), "unavailable", false],
    [state([entry("signed-out")]), "never", true],
    [state([entry("expired")]), "expired", true],
    [state([entry("signing-in")]), "unknown", true],
    [state([entry("valid", "2026-01-01T12:05:00.000Z")]), "expiring", true],
    [state([entry("valid", "2026-01-01T20:00:00.000Z")]), "valid", true],
  ] as const)("#444/AC-4 %# maps to %s", (aws, wanted, loginPossible) => {
    const found = cloudLookup(aws, "acme", NOW);
    assert.equal(found.cloud.state, wanted);
    assert.equal(found.loginPossible, loginPossible);
    assert.equal(found.cloud.sessionId, "acme");
  });
});

describe("#444/AC-5 when a sign-in has finished", () => {
  it.each([
    [state([entry("valid", "2099-01-01T00:00:00.000Z")]), "valid"],
    [state([entry("signing-in")], "acme"), "pending"],
    [state([entry("expired")], "acme"), "pending"],
    [state([entry("expired")]), "failed"],
    [state([entry("signed-out")]), "failed"],
    [state([]), "failed"],
    [state([entry("expired")], "other"), "failed"],
  ] as const)("#444/AC-5 %# is %s", (aws, wanted) => {
    assert.equal(signInVerdict(aws, "acme"), wanted);
  });
});
