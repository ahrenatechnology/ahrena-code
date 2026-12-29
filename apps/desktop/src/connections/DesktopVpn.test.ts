import { assert, describe, it } from "@effect/vitest";
import { DesktopVpnAction, type DesktopVpnState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as DesktopVpn from "./DesktopVpn.ts";
import * as VpnPorts from "./VpnPorts.ts";
import { storedProfile } from "./test/vpnFakes.ts";
import {
  VALID_PROFILE,
  idleReport,
  makeHarness,
  type HarnessOptions,
  type VpnHarness,
} from "./test/vpnTestHarness.ts";

const decodeAction = Schema.decodeUnknownEffect(DesktopVpnAction);

const PASSWORD = "p4ss-word-for-test";
const USER = "alice-for-test";

// The person picks the file in the main process, so the fake picker holds it before the action.
const importAtlas = (
  h: VpnHarness,
  vpn: DesktopVpn.DesktopVpn["Service"],
  content = VALID_PROFILE,
) => {
  h.control.file = { _tag: "Picked", fileName: "atlas.ovpn", content };
  return vpn.control({ action: "import" });
};

const profileOf = (state: DesktopVpnState) => state.profiles[0];

function scenario(
  options: HarnessOptions,
  run: (h: VpnHarness) => Effect.Effect<void, never, DesktopVpn.DesktopVpn>,
) {
  const harness = makeHarness(options);
  return run(harness).pipe(Effect.provide(harness.layer));
}

describe("DesktopVpn detected profiles", () => {
  it.effect("#519/AC-1 lists an AWS VPN Client profile, and its first connect still asks", () =>
    scenario(
      {
        detected: [
          {
            _tag: "Found",
            name: "acme-prod",
            content: Redacted.make(VALID_PROFILE),
            federatedAuth: false,
          },
        ],
      },
      (h) =>
        Effect.gen(function* () {
          const vpn = yield* DesktopVpn.DesktopVpn;
          const state = yield* vpn.getState;
          assert.equal(profileOf(state)?.name, "acme-prod");
          assert.equal(state.importRefusal, null);
          assert.equal(h.control.confirm.asked.length, 0);
          yield* vpn.control({ action: "connect", profileId: "acme-prod" });
          assert.deepStrictEqual(h.control.confirm.asked, [
            { kind: "first-connect", name: "acme-prod", hosts: ["vpn.example.com"] },
          ]);
        }),
    ),
  );
});

describe("DesktopVpn import", () => {
  it.effect(
    "imports a valid profile, kept by the store and carrying no profile text in state",
    () =>
      scenario({}, (h) =>
        Effect.gen(function* () {
          const vpn = yield* DesktopVpn.DesktopVpn;
          const state = yield* importAtlas(h, vpn);
          assert.equal(state.status, "ready");
          assert.equal(profileOf(state)?.name, "atlas");
          assert.equal(profileOf(state)?.id, "atlas");
          assert.equal(profileOf(state)?.federated, false);
          assert.equal(state.importRefusal, null);
          assert.equal(h.saved.length, 1);
          assert.equal(JSON.stringify(state).includes("vpn.example.com"), false);
        }),
      ),
  );
});

describe("DesktopVpn renderer import", () => {
  it.effect("cannot be handed a profile by the renderer", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        // What a compromised renderer could send over the IPC channel.
        const action = yield* decodeAction({
          action: "import",
          fileName: "evil.ovpn",
          content: `${VALID_PROFILE}\nremote evil.example.com 1194`,
        }).pipe(Effect.orDie);
        const state = yield* vpn.control(action);
        assert.equal(state.profiles.length, 0);
        assert.equal(h.saved.length, 0);
        assert.equal(h.control.confirm.asked.length, 0);
      }),
    ),
  );
});

describe("DesktopVpn gate", () => {
  it.effect("does nothing and calls no helper while the Labs flag is off", () =>
    scenario({ enabled: false }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        assert.equal((yield* vpn.getState).status, "disabled");
        const state = yield* importAtlas(h, vpn);
        assert.equal(state.status, "disabled");
        assert.equal(h.saved.length, 0);
        assert.equal(h.requests.length, 0);
      }),
    ),
  );

  it.effect("reports an unsupported platform", () =>
    scenario({ platform: "linux" }, () =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        assert.equal((yield* vpn.getState).status, "unsupported");
      }),
    ),
  );
});

describe("DesktopVpn connection", () => {
  it.effect("walks every state against the fake helper", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        let state = yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.deepStrictEqual(profileOf(state)?.connection, { phase: "connecting" });
        assert.equal(h.requests.at(-1)?.type, "start");

        h.control.report = { ...idleReport, state: "connected" };
        h.control.addresses = new Set(["10.8.0.6"]);
        state = yield* vpn.refresh;
        const up = profileOf(state)?.connection;
        assert.equal(up?.phase, "connected");
        assert.equal(up?.phase === "connected" ? up.ip : null, "10.8.0.6");

        h.control.report = { ...idleReport, state: "connecting" };
        state = yield* vpn.refresh;
        assert.equal(profileOf(state)?.connection.phase, "reconnecting");

        h.control.report = { ...idleReport, state: "connected" };
        state = yield* vpn.refresh;
        assert.equal(profileOf(state)?.connection.phase, "connected");

        state = yield* vpn.control({ action: "disconnect", profileId: "atlas" });
        assert.equal(profileOf(state)?.connection.phase, "disconnecting");
        assert.equal(h.requests.at(-1)?.type, "stop");

        h.control.report = idleReport;
        state = yield* vpn.refresh;
        assert.equal(profileOf(state)?.connection.phase, "disconnected");
      }),
    ),
  );

  it.effect("shows the reason code of a failure and never the helper's detail", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        h.control.report = {
          ...idleReport,
          state: "failed",
          failure: "auth_failed",
          failure_detail: "AUTH_FAILED for /Users/alice/secret.ovpn",
        };
        const state = yield* vpn.refresh;
        assert.deepStrictEqual(profileOf(state)?.connection, {
          phase: "error",
          reason: "auth_failed",
        });
        assert.equal(JSON.stringify(state).includes("secret.ovpn"), false);
      }),
    ),
  );

  it.effect(
    "#1014/AC-2 reports helper_unreachable, with an engine that may still run, when the helper cannot be reached",
    () =>
      scenario({}, (h) =>
        Effect.gen(function* () {
          const vpn = yield* DesktopVpn.DesktopVpn;
          yield* importAtlas(h, vpn);
          h.control.unreachable = true;
          let state = yield* vpn.control({ action: "connect", profileId: "atlas" });
          assert.deepStrictEqual(profileOf(state)?.connection, {
            phase: "error",
            reason: "helper_unreachable",
            engineRunning: true,
          });
          h.control.unreachable = false;
          state = yield* vpn.control({ action: "disconnect", profileId: "atlas" });
          assert.equal(h.requests.at(-1)?.type, "stop");
          assert.deepStrictEqual(profileOf(state)?.connection, { phase: "disconnected" });
        }),
      ),
  );

  it.effect("does not start while the helper is not approved, and says so", () =>
    scenario({ helperStatus: "approval-pending" }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        const state = yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.equal(state.problem, "helper-not-approved");
        assert.equal(state.helper, "approval-pending");
        assert.equal(
          h.requests.some((request) => request.type === "start"),
          false,
        );
        yield* vpn.control({ action: "open-helper-settings" });
        assert.equal(h.control.settingsOpened, 1);
      }),
    ),
  );

  it.effect("#1003/AC-2 sends nothing to the helper from a copy outside /Applications", () =>
    scenario({ helperStatus: "outside-applications" }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        const connect = yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.equal(connect.problem, "helper-not-approved");
        assert.equal(connect.helper, "outside-applications");
        yield* vpn.control({ action: "disconnect", profileId: "atlas" });
        const refreshed = yield* vpn.refresh;
        assert.equal(refreshed.helper, "outside-applications");
        assert.deepStrictEqual(h.requests, []);
      }),
    ),
  );

  it.effect("keeps one VPN at a time", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        h.control.file = { _tag: "Picked", fileName: "bravo.ovpn", content: VALID_PROFILE };
        yield* vpn.control({ action: "import" });
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        const state = yield* vpn.control({ action: "connect", profileId: "bravo" });
        assert.equal(state.problem, "other-vpn-active");
      }),
    ),
  );

  it.effect("refuses an action on a profile it does not have", () =>
    scenario({}, () =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* vpn.control({ action: "connect", profileId: "nope" });
        assert.equal(state.problem, "unknown-profile");
      }),
    ),
  );

  it.effect("cancels a connection that has not finished through disconnect", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        yield* vpn.control({ action: "disconnect", profileId: "atlas" });
        assert.equal(h.requests.at(-1)?.type, "stop");
      }),
    ),
  );
});

describe("DesktopVpn credentials", () => {
  const prompted = (h: VpnHarness) => {
    h.control.report = {
      ...idleReport,
      state: "awaiting_input",
      prompt: { kind: "auth", challenge: null, echo: false },
    };
  };

  it.effect("asks the person and answers over the helper without keeping the secret", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn, `${VALID_PROFILE}\nauth-user-pass`);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        prompted(h);
        let state = yield* vpn.refresh;
        assert.equal(profileOf(state)?.connection.phase, "awaiting-input");

        state = yield* vpn.control({
          action: "answer",
          profileId: "atlas",
          username: USER,
          password: PASSWORD,
          remember: false,
        });
        const answer = h.requests.at(-1);
        assert.equal(answer?.type, "answer");
        assert.equal(
          answer?.type === "answer" && answer.password ? Redacted.value(answer.password) : "",
          PASSWORD,
        );
        assert.equal(profileOf(state)?.credentialsStored, false);
        assert.equal(JSON.stringify(state).includes(PASSWORD), false);
        assert.equal(JSON.stringify(h.saved).includes(PASSWORD), false);
      }),
    ),
  );

  it.effect("never writes a credential to a log", () => {
    const logged: string[] = [];
    const logger = Logger.make(({ message }) => {
      logged.push(JSON.stringify(message));
    });
    return scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn, `${VALID_PROFILE}\nauth-user-pass`);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        prompted(h);
        yield* vpn.refresh;
        yield* vpn.control({
          action: "answer",
          profileId: "atlas",
          username: USER,
          password: PASSWORD,
          remember: true,
        });
        h.control.report = {
          ...idleReport,
          state: "failed",
          failure: "auth_failed",
          failure_detail: `rejected ${PASSWORD}`,
        };
        yield* vpn.refresh;
        const everything = logged.join("\n");
        assert.equal(everything.includes(PASSWORD), false);
        assert.equal(everything.includes(USER), false);
        assert.equal(everything.includes("vpn.example.com"), false);
      }),
    ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });
});

describe("DesktopVpn federated profiles", () => {
  const federatedProfile = `${VALID_PROFILE}\nauth-federate\nauth-user-pass`;
  const waiting = (h: VpnHarness) => {
    h.control.report = {
      ...idleReport,
      federated: true,
      state: "awaiting_input",
      prompt: { kind: "dynamic_challenge", challenge: "sign-in", echo: false },
    };
  };

  it.effect("waits for the browser, and stops cleanly while the sign-in is not available", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn, federatedProfile);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        waiting(h);
        const state = yield* vpn.refresh;
        assert.equal(profileOf(state)?.connection.phase, "awaiting-browser");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const after = yield* vpn.getState;
        assert.deepStrictEqual(profileOf(after)?.connection, {
          phase: "error",
          reason: "federated_unavailable",
        });
        assert.equal(
          h.requests.some((request) => request.type === "stop"),
          true,
        );
      }),
    ),
  );

  it.effect("answers the dynamic challenge with what the sign-in returns", () =>
    scenario(
      {
        federated: Layer.succeed(VpnPorts.VpnFederatedSignIn, {
          run: () => Effect.succeed(Redacted.make("saml-response-for-test")),
        }),
      },
      (h) =>
        Effect.gen(function* () {
          const vpn = yield* DesktopVpn.DesktopVpn;
          yield* importAtlas(h, vpn, federatedProfile);
          yield* vpn.control({ action: "connect", profileId: "atlas" });
          waiting(h);
          yield* vpn.refresh;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const answer = h.requests.at(-1);
          assert.equal(answer?.type, "answer");
          assert.equal(answer?.type === "answer" ? answer.prompt : "", "dynamic_challenge");
        }),
    ),
  );
});

describe("DesktopVpn profiles", () => {
  it.effect("removes a profile that is not in use and refuses one that is", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        let state = yield* vpn.control({ action: "remove", profileId: "atlas" });
        assert.equal(state.problem, "busy");
        assert.equal(state.profiles.length, 1);
        yield* vpn.control({ action: "disconnect", profileId: "atlas" });
        h.control.report = idleReport;
        yield* vpn.refresh;
        state = yield* vpn.control({ action: "remove", profileId: "atlas" });
        assert.equal(state.profiles.length, 0);
      }),
    ),
  );

  it.effect("offers the environments and bindings the settings hold", () =>
    scenario({}, () =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* vpn.getState;
        assert.equal(state.environments[0]?.label, "Test environment");
        assert.equal(state.bindings[0]?.profileName, "atlas");
      }),
    ),
  );
});

describe("DesktopVpn automatic reconnect", () => {
  const stored = {
    profiles: [
      storedProfile({
        hostsConfirmedAt: "2026-01-02T00:00:00.000Z",
        credentials: "stored",
        secrets: { username: Redacted.make(USER), password: Redacted.make(PASSWORD) },
      }),
    ],
  };
  const startsSent = (h: VpnHarness) =>
    h.requests.filter((request) => request.type === "start").length;

  // Connected, then the link fails: the profile now waits for its first automatic attempt.
  const drop = (h: VpnHarness, vpn: DesktopVpn.DesktopVpn["Service"]) =>
    Effect.gen(function* () {
      yield* vpn.control({ action: "connect", profileId: "atlas" });
      h.control.report = { ...idleReport, state: "connected" };
      yield* vpn.refresh;
      h.control.report = { ...idleReport, state: "failed", failure: "engine_exited" };
      return yield* vpn.refresh;
    });

  it.effect("#957/AC-1 shows a dropped profile as reconnecting and starts it again", () =>
    scenario({ storedDocument: stored }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* drop(h, vpn);
        assert.equal(profileOf(state)?.connection.phase, "reconnecting");
        yield* TestClock.adjust("5 seconds");
        assert.equal(startsSent(h), 2);
        assert.equal(profileOf(yield* vpn.getState)?.connection.phase, "reconnecting");
      }),
    ),
  );

  it.effect("#957/AC-2 keeps a profile disconnected once the person disconnects it", () =>
    scenario({ storedDocument: stored }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* drop(h, vpn);
        const state = yield* vpn.control({ action: "disconnect", profileId: "atlas" });
        assert.equal(profileOf(state)?.connection.phase, "disconnected");
        yield* TestClock.adjust("10 minutes");
        assert.equal(startsSent(h), 1);
      }),
    ),
  );

  it.effect("#957/AC-3 cancels a pending reconnect when stored credentials are turned off", () =>
    scenario({ storedDocument: stored }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* drop(h, vpn);
        const state = yield* vpn.control({
          action: "set-credential-mode",
          profileId: "atlas",
          mode: "ask",
        });
        assert.deepStrictEqual(profileOf(state)?.connection, {
          phase: "error",
          reason: "engine_exited",
          dropped: true,
        });
        yield* TestClock.adjust("10 minutes");
        assert.equal(startsSent(h), 1);
      }),
    ),
  );

  it.effect("#957/AC-3 cancels a pending reconnect when the stored credentials are forgotten", () =>
    scenario({ storedDocument: stored }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* drop(h, vpn);
        const state = yield* vpn.control({ action: "forget-credentials", profileId: "atlas" });
        assert.equal(profileOf(state)?.connection.phase, "error");
        yield* TestClock.adjust("10 minutes");
        assert.equal(startsSent(h), 1);
      }),
    ),
  );

  it.effect("removes a profile that waits for a reconnect, and starts nothing for it", () =>
    scenario({ storedDocument: stored }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* drop(h, vpn);
        const state = yield* vpn.control({ action: "remove", profileId: "atlas" });
        assert.equal(state.profiles.length, 0);
        yield* TestClock.adjust("10 minutes");
        assert.equal(startsSent(h), 1);
      }),
    ),
  );
});

describe("DesktopVpn after the app restarts", () => {
  const TUNNEL = "172.16.100.40";
  const recorded = {
    profiles: [storedProfile({ hostsConfirmedAt: "2026-01-02T00:00:00.000Z" })],
    activeProfileId: "atlas",
  };

  it.effect(
    "#1015/AC-1 shows the live session on a retired helper as connected, with no refresh asked",
    () => {
      const h = makeHarness({ storedDocument: recorded });
      h.control.report = { ...idleReport, state: "connected" };
      h.control.errorOn = { start: "helper_replaced" };
      h.control.addresses = new Set([TUNNEL]);
      return Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const connection = profileOf(yield* vpn.getState)?.connection;
        assert.equal(connection?.phase, "connected");
        assert.equal(connection?.phase === "connected" ? connection.ip : "", TUNNEL);
        assert.equal(
          h.requests.some((request) => request.type === "start" || request.type === "stop"),
          false,
        );
      }).pipe(Effect.provide(h.layer));
    },
  );
});

describe("DesktopVpn helper of another version", () => {
  const recorded = {
    profiles: [storedProfile({ hostsConfirmedAt: "2026-01-02T00:00:00.000Z" })],
    activeProfileId: "atlas",
  };

  it.effect("#1016/AC-2 keeps the registration of a helper of the app's own version", () => {
    const h = makeHarness({ appVersion: "0.14.0" });
    h.control.report = { ...idleReport, version: "0.14.0" };
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      assert.equal((yield* vpn.refresh).helperVersion, "0.14.0");
      assert.equal(h.control.reregistered, 0);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect(
    "#1016/AC-2 registers again, once, a helper of another version with no tunnel up",
    () => {
      const h = makeHarness({ appVersion: "0.14.0" });
      h.control.report = { ...idleReport, version: "0.12.0" };
      return Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* vpn.refresh;
        yield* vpn.refresh;
        assert.equal(h.control.reregistered, 1);
      }).pipe(Effect.provide(h.layer));
    },
  );

  it.effect("#1016/AC-2 registers again a helper that names no version", () => {
    const h = makeHarness({ appVersion: "0.14.0" });
    const { version: _dropped, ...older } = { ...idleReport, version: "" };
    h.control.report = older;
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      yield* vpn.refresh;
      assert.equal(h.control.reregistered, 1);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("#1016/AC-2 waits until the tunnel ends to register a stale helper again", () => {
    const h = makeHarness({ appVersion: "0.14.0", storedDocument: recorded });
    h.control.report = { ...idleReport, state: "connected", version: "0.12.0" };
    h.control.addresses = new Set(["172.16.100.40"]);
    return Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      assert.equal(profileOf(yield* vpn.refresh)?.connection.phase, "connected");
      assert.equal(h.control.reregistered, 0);
      yield* vpn.control({ action: "disconnect", profileId: "atlas" });
      assert.equal(h.control.reregistered, 0);
      h.control.report = { ...idleReport, version: "0.12.0" };
      assert.equal(profileOf(yield* vpn.refresh)?.connection.phase, "disconnected");
      assert.equal(h.control.reregistered, 1);
    }).pipe(Effect.provide(h.layer));
  });
});
