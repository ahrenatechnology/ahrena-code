import { assert, describe, it } from "@effect/vitest";
import type { DesktopAwsSessionEntry, DesktopAwsState } from "@t3tools/contracts";

import { cloudLookup, credentialsLive, endOf, signInVerdict } from "./SsmCloudLink.ts";

const NOW = Date.parse("2026-01-01T10:00:00.000Z");

const entry = (
  status: DesktopAwsSessionEntry["status"],
  expiresAt: string | null = null,
  problem: DesktopAwsSessionEntry["problem"] = null,
): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status,
  expiresAt,
  profiles: [],
  activeProfile: { accountId: "111111111111", roleName: "Admin" },
  problem,
});
const state = (
  sessions: ReadonlyArray<DesktopAwsSessionEntry>,
  flowFor: string | null = null,
): DesktopAwsState => ({
  status: flowFor === null ? "idle" : "signing-in",
  sessions,
  outOfScope: [],
  flow: flowFor === null ? null : { sessionId: flowFor, step: "device-code", deviceCode: null },
  problem: null,
});

describe("#444/AC-4 the linked AWS session as the connection sees it", () => {
  it.each([
    [state([]), "not-found", false],
    [state([entry("signed-out")]), "never", true],
    [state([entry("signed-out", null, "unreachable")]), "unknown", true],
    [state([entry("expired")]), "expired", true],
    [state([entry("signing-in")]), "unknown", true],
    [state([entry("valid", "2099-01-01T00:00:00.000Z")]), "valid", true],
  ] as const)("#444/AC-4 %# maps to %s", (aws, wanted, loginPossible) => {
    const found = cloudLookup(aws, "acme", NOW);
    assert.equal(found.cloud.state, wanted);
    assert.equal(found.loginPossible, loginPossible);
    assert.equal(found.cloud.sessionId, "acme");
  });

  it("#1017/AC-1 reads a refreshable session near its token's end as valid, not expiring", () => {
    const near = "2026-01-01T10:05:00.000Z";
    assert.equal(cloudLookup(state([entry("valid", near)]), "acme", NOW).cloud.state, "expiring");
    const refreshable = { ...entry("valid", near), refreshable: true };
    assert.equal(cloudLookup(state([refreshable]), "acme", NOW).cloud.state, "valid");
  });

  it("#518/AC-2 keeps a valid session valid when the cached access token's own end has passed", () => {
    const aws = state([entry("valid", "2020-01-01T00:00:00.000Z")]);
    assert.isTrue(credentialsLive(aws, "acme"));
    assert.isNull(endOf(aws, "acme"));
  });
});

describe("#445/AC-2 the end of a session's credentials", () => {
  it.each([
    ["expired", true],
    ["valid", false],
    ["signing-in", false],
  ] as const)("a %s session has ended: %s", (status, ended) => {
    const found = endOf(state([entry(status, "2026-01-01T10:00:00.000Z")]), "acme");
    assert.equal(found !== null, ended);
    if (found !== null)
      assert.deepEqual(found, { sessionId: "acme", expiredAt: "2026-01-01T10:00:00.000Z" });
  });

  it("#539/AC-1 a signed-out session has ended, and one the CLI could not be asked about has not", () => {
    assert.deepEqual(endOf(state([entry("signed-out")]), "acme"), {
      sessionId: "acme",
      expiredAt: null,
    });
    assert.isNull(endOf(state([entry("signed-out", null, "unreachable")]), "acme"));
  });

  it("is not an end when the session is unknown", () => {
    assert.isNull(endOf(state([]), "acme"));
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

describe("#771/AC-5 the one rule for the session's time", () => {
  it("a time that passed is not shown beside a valid session", () => {
    const aws = state([entry("valid", "2026-01-01T09:59:00.000Z")]);
    const found = cloudLookup(aws, "acme", NOW).cloud;
    assert.equal(found.state, "valid");
    assert.isNull(found.expiresAt);
  });

  it("a failed check keeps the last known expiry", () => {
    const expiresAt = "2026-01-01T12:00:00.000Z";
    const aws = state([entry("signed-out", expiresAt, "unreachable")]);
    assert.deepEqual(cloudLookup(aws, "acme", NOW).cloud, {
      sessionId: "acme",
      state: "unknown",
      expiresAt,
    });
  });

  it("an expiry that passed with a failed check does not drop a live tunnel", () => {
    const aws = state([entry("expired", "2026-01-01T09:00:00.000Z", "unreachable")]);
    assert.equal(cloudLookup(aws, "acme", NOW).cloud.state, "expired");
    assert.isNull(endOf(aws, "acme"));
  });
});
