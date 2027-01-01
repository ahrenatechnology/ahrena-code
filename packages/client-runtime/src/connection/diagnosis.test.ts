import { EnvironmentAuthInvalidError, EnvironmentScopeRequiredError } from "@t3tools/contracts";
import {
  RelayEnvironmentEndpointUnavailableError,
  type RelayProtectedError,
} from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";

import { presentConnectionDiagnosis } from "./diagnosis.ts";
import {
  mapManagedRelayError,
  mapRemoteDpopEnvironmentError,
  mapRemoteEnvironmentError,
} from "./errors.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionAttemptError,
  ConnectionTransientError,
  type SupervisorConnectionState,
} from "./model.ts";
import { ManagedRelayRequestFailedError } from "../relay/managedRelay.ts";

const backoff = (lastFailure: ConnectionAttemptError): SupervisorConnectionState => ({
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "backoff",
  attempt: 3,
  lastFailure,
  retryAt: Date.UTC(2026, 9, 19, 12, 0, 30),
});

const fromRelay = (relayError: RelayProtectedError) =>
  mapManagedRelayError(
    new ManagedRelayRequestFailedError({
      action: "connect relay environment",
      cause: relayError,
      relayError,
    }),
  );

const unavailable = (endpointFailure: "tunnel_down" | "origin_unreachable") =>
  fromRelay(
    new RelayEnvironmentEndpointUnavailableError({
      code: "environment_endpoint_unavailable",
      reason: "endpoint_request_failed",
      endpointFailure,
      endpointStatus: endpointFailure === "tunnel_down" ? 530 : 502,
      traceId: "trace-1",
    }),
  );

const diagnose = (state: SupervisorConnectionState, via: "relay" | "direct" = "relay") =>
  presentConnectionDiagnosis({ hostLabel: "Mac mini", state, via });

const results = (state: SupervisorConnectionState, via?: "relay" | "direct") =>
  diagnose(state, via)?.hops.map((hop) => `${hop.hop}:${hop.result}`);

describe("presentConnectionDiagnosis", () => {
  it("tells a working tunnel apart from Ahrena Code not answering", () => {
    expect(diagnose(backoff(unavailable("origin_unreachable")))?.headline).toBe(
      "Tunnel works, but Ahrena Code on Mac mini did not answer",
    );
    expect(results(backoff(unavailable("origin_unreachable")), "direct")).toEqual([
      "device:ok",
      "relay:ok",
      "tunnel:ok",
      "server:failed",
    ]);
  });

  it("stops at Ahrena Connect when this device cannot reach the relay", () => {
    const failure = mapManagedRelayError(
      new ManagedRelayRequestFailedError({
        action: "connect relay environment",
        transportFailed: true,
        cause: new TypeError("Failed to fetch"),
      }),
    );
    const state = backoff(failure);
    expect(diagnose(state)?.headline).toBe("This device can't reach Ahrena Connect");
    expect(diagnose(state)?.retryAttempt).toBe(3);
    expect(
      diagnose({ ...state, phase: "connecting", attempt: 4, retryAt: null })?.retryAttempt,
    ).toBe(4);
    expect(diagnose({ ...state, phase: "offline", retryAt: null })?.retryAttempt).toBeNull();
    expect(results(state)).toEqual([
      "device:ok",
      "relay:failed",
      "tunnel:unchecked",
      "server:unchecked",
    ]);
  });

  it("uses the relay health check before any connect attempt fails", () => {
    const diagnosis = presentConnectionDiagnosis({
      hostLabel: "Mac mini",
      state: AVAILABLE_CONNECTION_STATE,
      via: "relay",
      relayStatus: { status: "offline", endpointFailure: "tunnel_down", endpointStatus: 530 },
    });
    expect(diagnosis?.headline).toBe("Mac mini's tunnel is offline");
    const origin = presentConnectionDiagnosis({
      hostLabel: "Mac mini",
      state: AVAILABLE_CONNECTION_STATE,
      via: "direct",
      relayStatus: { status: "offline", endpointFailure: "origin_unreachable" },
    });
    expect(origin?.hops.map((hop) => hop.hop)).toEqual(["device", "relay", "tunnel", "server"]);
  });

  it("explains expired, revoked, missing, proof-rejected, and forbidden access instead of generic refusal", () => {
    const expired = diagnose(
      {
        ...AVAILABLE_CONNECTION_STATE,
        desired: true,
        network: "online",
        phase: "blocked",
        attempt: 1,
        lastFailure: mapRemoteEnvironmentError(
          new EnvironmentAuthInvalidError({
            code: "auth_invalid",
            reason: "invalid_credential",
            credentialFailureReason: "session_expired",
            traceId: "trace-expired",
          }),
          "direct",
        ),
      },
      "direct",
    );
    expect(expired?.headline).toBe("This device's session on Mac mini expired");
    expect(expired?.retryAttempt).toBeNull();
    expect(expired?.facts).toContainEqual(["Attempts", "1"]);
    expect(expired?.steps.join(" ")).toContain("session on Mac mini expired");
    expect(expired?.facts).toContainEqual(["Cause", "session_expired"]);

    const revoked = diagnose(
      backoff(
        mapRemoteEnvironmentError(
          new EnvironmentAuthInvalidError({
            code: "auth_invalid",
            reason: "invalid_credential",
            credentialFailureReason: "session_revoked",
            traceId: "trace-revoked",
          }),
          "direct",
        ),
      ),
      "direct",
    );
    expect(revoked?.headline).toBe("This device's access to Mac mini was revoked");
    expect(revoked?.steps.join(" ")).toContain("access to Mac mini was revoked");
    expect(revoked?.facts).toContainEqual(["Cause", "session_revoked"]);

    const missing = diagnose(
      backoff(
        mapRemoteEnvironmentError(
          new EnvironmentAuthInvalidError({
            code: "auth_invalid",
            reason: "missing_credential",
            traceId: "trace-missing",
          }),
          "direct",
        ),
      ),
      "direct",
    );
    expect(missing?.headline).toBe("Ahrena Code on Mac mini did not receive this device's sign-in");
    expect(missing?.steps.join(" ")).toContain("Authorization header");
    expect(missing?.steps.join(" ")).toContain("pair this device again");

    const missingViaRelay = diagnose(
      backoff(
        mapRemoteEnvironmentError(
          new EnvironmentAuthInvalidError({
            code: "auth_invalid",
            reason: "missing_credential",
            traceId: "trace-missing-relay",
          }),
          "relay",
        ),
      ),
      "relay",
    );
    expect(missingViaRelay?.headline).toBe(
      "Ahrena Code on Mac mini did not receive this device's sign-in",
    );
    expect(missingViaRelay?.steps.join(" ")).toContain(
      "sign out of Ahrena Connect and sign in again",
    );
    expect(missingViaRelay?.steps.join(" ")).not.toContain("pair");

    const proofRejected = diagnose(
      backoff(
        mapRemoteDpopEnvironmentError(
          new EnvironmentAuthInvalidError({
            code: "auth_invalid",
            reason: "invalid_credential",
            dpopFailureReason: "request_mismatch",
            traceId: "trace-proof",
          }),
          "direct",
        ),
      ),
      "direct",
    );
    expect(proofRejected?.headline).toBe(
      "Ahrena Code on Mac mini rejected this device's sign-in proof",
    );
    expect(proofRejected?.steps.join(" ")).not.toContain("expired or was revoked");
    expect(proofRejected?.steps.join(" ")).toContain("pair this device again");

    const proofRejectedViaRelay = diagnose(
      backoff(
        mapRemoteDpopEnvironmentError(
          new EnvironmentAuthInvalidError({
            code: "auth_invalid",
            reason: "invalid_credential",
            dpopFailureReason: "request_mismatch",
            traceId: "trace-proof-relay",
          }),
          "relay",
        ),
      ),
      "relay",
    );
    expect(proofRejectedViaRelay?.headline).toBe(
      "Ahrena Code on Mac mini rejected this device's sign-in proof",
    );
    expect(proofRejectedViaRelay?.steps.join(" ")).toContain(
      "sign out of Ahrena Connect and sign in again",
    );
    expect(proofRejectedViaRelay?.steps.join(" ")).not.toContain("pair");

    const forbidden = diagnose(
      backoff(
        mapRemoteEnvironmentError(
          new EnvironmentScopeRequiredError({
            code: "insufficient_scope",
            requiredScope: "orchestration:read",
            traceId: "trace-scope",
          }),
          "direct",
        ),
      ),
      "direct",
    );
    expect(forbidden?.headline).toBe("This device does not have permission to access Mac mini");
    expect(forbidden?.steps.join(" ")).not.toContain("Make sure Ahrena Code is running");
    expect(forbidden?.steps.join(" ")).toContain("permissions");

    const legacy = diagnose(
      backoff(
        mapRemoteEnvironmentError(
          new EnvironmentAuthInvalidError({
            code: "auth_invalid",
            reason: "invalid_credential",
            traceId: "trace-legacy",
          }),
          "direct",
        ),
      ),
      "direct",
    );
    expect(legacy?.headline).toBe("Ahrena Code on Mac mini did not accept this device");
    expect(legacy?.steps.join(" ")).toContain("expired or was revoked");
  });

  describe("#1305/AC-3 names the cause of an unreachable direct route", () => {
    const direct = (
      detail: string,
      reason: "network" | "remote-unavailable" = "remote-unavailable",
      directLoopbackPort: number | null = null,
    ) =>
      presentConnectionDiagnosis({
        hostLabel: "workstation",
        state: backoff(new ConnectionTransientError({ reason, detail })),
        via: "direct",
        directLoopbackPort,
      })?.headline;

    it("says the SSH tunnel is not running when nothing answers on its local port", () => {
      expect(direct("Failed to fetch", "network", 3773)).toBe(
        "The SSH tunnel to workstation is not running: nothing answers on port 3773",
      );
    });

    it("says the port refused the connection", () => {
      expect(
        direct(
          "Could not prepare the SSH environment: ssh: connect to host workstation port 22: Connection refused",
        ),
      ).toBe("workstation refused the connection on port 22");
    });

    it("says the host is unreachable", () => {
      expect(
        direct(
          "Could not prepare the SSH environment: ssh: connect to host workstation port 22: No route to host",
        ),
      ).toBe("workstation is unreachable from this device");
    });
  });

  describe("a direct route through the person's own forward to the old server port", () => {
    const forwarded = (
      directLoopbackPort: number,
      detail = "Failed to fetch",
      reason: "network" | "remote-unavailable" = "network",
    ) =>
      presentConnectionDiagnosis({
        hostLabel: "workstation",
        state: backoff(new ConnectionTransientError({ reason, detail })),
        via: "direct",
        directLoopbackPort,
      });

    it("#1306/AC-1 a refused loopback 3773 shows the port-moved notice in place of the plain refusal", () => {
      const diagnosis = forwarded(
        3773,
        "connect ECONNREFUSED 127.0.0.1:3773 Connection refused",
        "remote-unavailable",
      );
      expect(diagnosis?.headline).toBe("The server moved from port 3773 to 3780");
      expect(diagnosis?.steps).toContain("Point the forward at port 3780.");
    });

    it("#1306/AC-1 a local port that ends in 3773 is read as a forward to 3773", () => {
      const diagnosis = forwarded(23773, "connect ECONNREFUSED 127.0.0.1:23773");
      expect(diagnosis?.headline).toBe("The server moved from port 3773 to 3780");
      expect(diagnosis?.steps).toContain("Point the forward at port 3780.");
    });

    it("#1306/AC-1 a silent loopback 3773 keeps the tunnel headline and adds the forward step", () => {
      const diagnosis = forwarded(23773);
      expect(diagnosis?.headline).toBe(
        "The SSH tunnel to workstation is not running: nothing answers on port 23773",
      );
      expect(diagnosis?.steps.at(-1)).toBe("Point the forward at port 3780.");
    });

    it("keeps the tunnel headline for a forward to any other port", () => {
      expect(forwarded(23780)?.steps).not.toContain("Point the forward at port 3780.");
      expect(forwarded(23780)?.headline).toBe(
        "The SSH tunnel to workstation is not running: nothing answers on port 23780",
      );
      expect(forwarded(3774)?.headline).toBe(
        "The SSH tunnel to workstation is not running: nothing answers on port 3774",
      );
    });

    it("keeps the unreachable headline, which no forward explains", () => {
      expect(forwarded(23773, "No route to host")?.headline).toBe(
        "workstation is unreachable from this device",
      );
    });
  });
});
