import { assert, describe, it } from "@effect/vitest";
import type { DesktopVpnConnection } from "@t3tools/contracts";
import type { HelperStatusReport } from "./VpnHelperProtocol.ts";
import { reasonForHelperCode, connectionFromReport } from "./VpnConnectionState.ts";

const NOW = "2026-12-19T10:00:00.000Z";
const EARLIER = "2026-12-19T09:00:00.000Z";

const report = (overrides: Partial<HelperStatusReport>): HelperStatusReport => ({
  type: "status",
  state: "idle",
  prompt: null,
  failure: null,
  failure_detail: null,
  federated: false,
  ...overrides,
});

const map = (
  overrides: Partial<HelperStatusReport>,
  previous: DesktopVpnConnection = { phase: "disconnected" },
  ip: string | null = null,
) => connectionFromReport(report(overrides), { previous, now: NOW, ip });

describe("connectionFromReport", () => {
  it("maps idle to disconnected", () => {
    assert.deepStrictEqual(map({ state: "idle" }), { phase: "disconnected" });
  });

  it("maps starting and connecting to connecting on a fresh session", () => {
    assert.deepStrictEqual(map({ state: "starting" }), { phase: "connecting" });
    assert.deepStrictEqual(map({ state: "connecting" }), { phase: "connecting" });
  });

  it("maps connected with the address and the time it came up", () => {
    assert.deepStrictEqual(map({ state: "connected" }, { phase: "connecting" }, "10.1.2.3"), {
      phase: "connected",
      ip: "10.1.2.3",
      since: NOW,
    });
  });

  it("keeps since and the address while connected stays connected", () => {
    const previous: DesktopVpnConnection = { phase: "connected", ip: "10.1.2.3", since: EARLIER };
    assert.deepStrictEqual(map({ state: "connected" }, previous, null), previous);
  });

  it("infers reconnecting, stamped with when the link dropped, when a connected session goes back to connecting", () => {
    const previous: DesktopVpnConnection = { phase: "connected", ip: "10.1.2.3", since: EARLIER };
    assert.deepStrictEqual(map({ state: "connecting" }, previous), {
      phase: "reconnecting",
      since: NOW,
    });
  });

  it("stays reconnecting while the helper keeps connecting", () => {
    const previous: DesktopVpnConnection = { phase: "reconnecting", since: EARLIER };
    assert.deepStrictEqual(map({ state: "connecting" }, previous), previous);
  });

  it("comes back as connected with a new since after a reconnect", () => {
    const previous: DesktopVpnConnection = { phase: "reconnecting", since: EARLIER };
    assert.deepStrictEqual(map({ state: "connected" }, previous, "10.1.2.9"), {
      phase: "connected",
      ip: "10.1.2.9",
      since: NOW,
    });
  });

  it("maps a prompt to awaiting-input", () => {
    const prompt = { kind: "auth" as const, challenge: null, echo: false };
    assert.deepStrictEqual(map({ state: "awaiting_input", prompt }), {
      phase: "awaiting-input",
      prompt,
    });
  });

  it("maps a federated dynamic challenge to awaiting-browser", () => {
    const prompt = { kind: "dynamic_challenge" as const, challenge: "secret url", echo: false };
    assert.deepStrictEqual(map({ state: "awaiting_input", prompt, federated: true }), {
      phase: "awaiting-browser",
    });
  });

  it("cuts the challenge of a prompt to the 512 the screen takes", () => {
    const prompt = { kind: "auth" as const, challenge: "x".repeat(10_000), echo: false };
    assert.deepStrictEqual(map({ state: "awaiting_input", prompt }), {
      phase: "awaiting-input",
      prompt: { ...prompt, challenge: "x".repeat(512) },
    });
  });

  it("maps a rejected sign-in of a federated profile to sign_in_refused", () => {
    assert.deepStrictEqual(map({ state: "failed", failure: "auth_failed", federated: true }), {
      phase: "error",
      reason: "sign_in_refused",
    });
    assert.deepStrictEqual(map({ state: "failed", failure: "auth_failed", federated: false }), {
      phase: "error",
      reason: "auth_failed",
    });
  });

  it("maps stopping to disconnecting", () => {
    assert.deepStrictEqual(map({ state: "stopping" }), { phase: "disconnecting" });
  });

  it("maps a failure to its code and never to the detail", () => {
    const result = map({
      state: "failed",
      failure: "auth_failed",
      failure_detail: "AUTH_FAILED for user alice",
    });
    assert.deepStrictEqual(result, { phase: "error", reason: "auth_failed" });
  });

  it("maps a failure the app does not know to unknown", () => {
    assert.deepStrictEqual(map({ state: "failed", failure: "from_the_future" }), {
      phase: "error",
      reason: "unknown",
    });
    assert.deepStrictEqual(map({ state: "failed", failure: null }), {
      phase: "error",
      reason: "unknown",
    });
  });
});

describe("reasonForHelperCode", () => {
  it("maps every helper error code the contract names (#1013/AC-3)", () => {
    for (const code of [
      "unauthorized",
      "invalid_profile",
      "busy",
      "not_running",
      "no_prompt",
      "invalid_answer",
      "engine_unavailable",
      "helper_replaced",
      "too_many_connections",
      "internal",
    ]) {
      assert.strictEqual(reasonForHelperCode(code), code);
    }
  });

  it("does not let the helper choose an app-side reason", () => {
    assert.strictEqual(reasonForHelperCode("helper_unreachable"), "unknown");
    assert.strictEqual(reasonForHelperCode("bad_request"), "unknown");
  });
});
