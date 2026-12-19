import { assert, describe, it } from "@effect/vitest";
import { DesktopVpnAction, type DesktopVpnState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as DesktopVpn from "./DesktopVpn.ts";
import * as VpnPorts from "./VpnPorts.ts";
import { VALID_PROFILE, idleReport, makeHarness, type HarnessOptions } from "./vpnTestHarness.ts";

const decodeAction = Schema.decodeUnknownEffect(DesktopVpnAction);

const PASSWORD = "p4ss-word-for-test";
const USER = "alice-for-test";

// The person picks the file in the main process, so the fake picker holds it before the action.
const importAtlas = (
  h: ReturnType<typeof makeHarness>,
  vpn: DesktopVpn.DesktopVpn["Service"],
  content = VALID_PROFILE,
) => {
  h.control.file = { _tag: "Picked", fileName: "atlas.ovpn", content };
  return vpn.control({ action: "import" });
};

const profileOf = (state: DesktopVpnState) => state.profiles[0];

function scenario(
  options: HarnessOptions,
  run: (h: ReturnType<typeof makeHarness>) => Effect.Effect<void, never, DesktopVpn.DesktopVpn>,
) {
  const harness = makeHarness(options);
  return run(harness).pipe(Effect.provide(harness.layer));
}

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

  it.effect("marks an AWS federated profile as federated", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* importAtlas(h, vpn, `${VALID_PROFILE}\nauth-federate\nauth-user-pass`);
        assert.equal(profileOf(state)?.federated, true);
        assert.equal(profileOf(state)?.needsCredentials, false);
      }),
    ),
  );

  it.effect("refuses a profile that runs a command and says why, saving nothing", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* importAtlas(h, vpn, `${VALID_PROFILE}\nup /tmp/evil.sh`);
        assert.deepStrictEqual(state.importRefusal, {
          fileName: "atlas.ovpn",
          reason: "runs-commands",
          subject: "up",
        });
        assert.equal(state.profiles.length, 0);
        assert.equal(h.saved.length, 0);
      }),
    ),
  );

  it.effect("refuses a second profile with the same name", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        const state = yield* importAtlas(h, vpn);
        assert.equal(state.importRefusal?.reason, "duplicate");
        assert.equal(state.profiles.length, 1);
      }),
    ),
  );

  it.effect("refuses an import the store cannot keep", () =>
    scenario({ saveFails: true }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* importAtlas(h, vpn);
        assert.equal(state.importRefusal?.reason, "storage-unavailable");
        assert.equal(state.profiles.length, 0);
      }),
    ),
  );
});

describe("DesktopVpn import confirmation", () => {
  it.effect("shows the servers in a native confirmation before saving the profile", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* importAtlas(h, vpn);
        assert.deepStrictEqual(h.control.confirm.asked, [
          { kind: "import", name: "atlas", hosts: ["vpn.example.com"] },
        ]);
        assert.equal(state.profiles.length, 1);
        assert.equal(h.saved.at(-1)?.profiles[0]?.hostsConfirmedAt, null);
      }),
    ),
  );

  it.effect("saves nothing, and reports no refusal, when the person declines", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        h.control.confirm.importProfile = false;
        const state = yield* importAtlas(h, vpn);
        assert.equal(state.profiles.length, 0);
        assert.equal(state.importRefusal, null);
        assert.equal(h.saved.length, 0);
      }),
    ),
  );

  it.effect("asks nothing for a profile it refuses", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn, `${VALID_PROFILE}\nup /tmp/evil.sh`);
        assert.equal(h.control.confirm.asked.length, 0);
      }),
    ),
  );

  it.effect("does nothing when the person cancels the file picker", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const state = yield* vpn.control({ action: "import" });
        assert.equal(state.profiles.length, 0);
        assert.equal(state.importRefusal, null);
        assert.equal(h.control.confirm.asked.length, 0);
      }),
    ),
  );

  it.effect("refuses a file the picker could not read or found too large", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        h.control.file = { _tag: "TooLarge", fileName: "big.ovpn" };
        let state = yield* vpn.control({ action: "import" });
        assert.equal(state.importRefusal?.reason, "too-large");
        h.control.file = { _tag: "Unreadable", fileName: "gone.ovpn" };
        state = yield* vpn.control({ action: "import" });
        assert.equal(state.importRefusal?.reason, "not-a-profile");
        assert.equal(h.saved.length, 0);
      }),
    ),
  );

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

  it.effect("reports helper_unreachable when the helper cannot be reached", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        h.control.unreachable = true;
        const state = yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.deepStrictEqual(profileOf(state)?.connection, {
          phase: "error",
          reason: "helper_unreachable",
        });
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

describe("DesktopVpn first connection", () => {
  it.effect("asks once, naming the servers, and records that it happened", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        h.control.confirm.asked.length = 0;
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.deepStrictEqual(h.control.confirm.asked, [
          { kind: "first-connect", name: "atlas", hosts: ["vpn.example.com"] },
        ]);
        assert.equal(h.requests.at(-1)?.type, "start");
        const recorded = h.saved.at(-1)?.profiles[0];
        assert.equal(typeof recorded?.hostsConfirmedAt, "string");
        assert.equal(JSON.stringify(recorded?.secrets), "null");

        yield* vpn.control({ action: "disconnect", profileId: "atlas" });
        h.control.report = idleReport;
        yield* vpn.refresh;
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.equal(h.control.confirm.asked.length, 1);
      }),
    ),
  );

  it.effect("does not connect, and records nothing, when the person declines", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        h.control.confirm.firstConnect = false;
        const saves = h.saved.length;
        const state = yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.equal(
          h.requests.some((request) => request.type === "start"),
          false,
        );
        assert.equal(profileOf(state)?.connection.phase, "disconnected");
        assert.equal(h.saved.length, saves);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.equal(h.control.confirm.asked.filter((c) => c.kind === "first-connect").length, 2);
      }),
    ),
  );

  it.effect("does not ask before the helper is approved", () =>
    scenario({ helperStatus: "approval-pending" }, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        h.control.confirm.asked.length = 0;
        const state = yield* vpn.control({ action: "connect", profileId: "atlas" });
        assert.equal(state.problem, "helper-not-approved");
        assert.equal(h.control.confirm.asked.length, 0);
      }),
    ),
  );
});

describe("DesktopVpn credentials", () => {
  const prompted = (h: ReturnType<typeof makeHarness>) => {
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

  it.effect(
    "stores the credentials when asked to remember, and answers the next prompt itself",
    () =>
      scenario({}, (h) =>
        Effect.gen(function* () {
          const vpn = yield* DesktopVpn.DesktopVpn;
          yield* importAtlas(h, vpn, `${VALID_PROFILE}\nauth-user-pass`);
          yield* vpn.control({ action: "connect", profileId: "atlas" });
          prompted(h);
          yield* vpn.refresh;
          let state = yield* vpn.control({
            action: "answer",
            profileId: "atlas",
            username: USER,
            password: PASSWORD,
            remember: true,
          });
          assert.equal(profileOf(state)?.credentialsStored, true);
          assert.equal(profileOf(state)?.credentials, "stored");
          assert.equal(JSON.stringify(state).includes(PASSWORD), false);

          h.control.report = idleReport;
          yield* vpn.refresh;
          yield* vpn.control({ action: "connect", profileId: "atlas" });
          const before = h.requests.length;
          prompted(h);
          state = yield* vpn.refresh;
          assert.equal(h.requests.length, before + 2);
          assert.equal(h.requests.at(-1)?.type, "answer");
        }),
      ),
  );

  const secretsOf = (h: ReturnType<typeof makeHarness>) => h.saved.at(-1)?.profiles[0]?.secrets;

  const storeAtlasCredentials = (
    h: ReturnType<typeof makeHarness>,
    vpn: DesktopVpn.DesktopVpn["Service"],
  ) =>
    Effect.gen(function* () {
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
      h.control.report = idleReport;
      yield* vpn.refresh;
      yield* vpn.control({ action: "connect", profileId: "atlas" });
    });

  it.effect("remembers an answer only for the account prompt, never a key passphrase", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* storeAtlasCredentials(h, vpn);
        h.control.report = {
          ...idleReport,
          state: "awaiting_input",
          prompt: { kind: "private_key", challenge: null, echo: false },
        };
        yield* vpn.refresh;
        const before = h.saved.length;
        const state = yield* vpn.control({
          action: "answer",
          profileId: "atlas",
          password: "key-passphrase-for-test",
          remember: true,
        });
        assert.equal(h.requests.at(-1)?.type, "answer");
        assert.equal(profileOf(state)?.connection.phase, "connecting");
        assert.equal(h.saved.length, before);
        assert.equal(Redacted.value(secretsOf(h)!.password), PASSWORD);
        assert.equal(Redacted.value(secretsOf(h)!.username), USER);
      }),
    ),
  );

  it.effect("never stores a challenge answer, so the next challenge is asked again", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn, `${VALID_PROFILE}\nauth-user-pass`);
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        h.control.report = {
          ...idleReport,
          state: "awaiting_input",
          prompt: { kind: "auth", challenge: "Enter the code", echo: true },
        };
        yield* vpn.refresh;
        yield* vpn.control({
          action: "answer",
          profileId: "atlas",
          username: USER,
          password: PASSWORD,
          challengeResponse: "123456",
          remember: true,
        });
        assert.equal(JSON.stringify(h.saved.at(-1)).includes("123456"), false);
        assert.equal("challengeResponse" in secretsOf(h)!, false);

        h.control.report = idleReport;
        yield* vpn.refresh;
        yield* vpn.control({ action: "connect", profileId: "atlas" });
        const before = h.requests.length;
        h.control.report = {
          ...idleReport,
          state: "awaiting_input",
          prompt: { kind: "auth", challenge: "Enter the code", echo: true },
        };
        const state = yield* vpn.refresh;
        assert.equal(h.requests.length, before + 1);
        assert.equal(profileOf(state)?.connection.phase, "awaiting-input");
      }),
    ),
  );

  it.effect("forgets stored credentials", () =>
    scenario({}, (h) =>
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
        const state = yield* vpn.control({ action: "forget-credentials", profileId: "atlas" });
        assert.equal(profileOf(state)?.credentialsStored, false);
        assert.equal(JSON.stringify(h.saved.at(-1)?.profiles[0]?.secrets), "null");
      }),
    ),
  );

  it.effect("refuses an answer when nothing is waiting for one", () =>
    scenario({}, (h) =>
      Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        yield* importAtlas(h, vpn);
        const state = yield* vpn.control({
          action: "answer",
          profileId: "atlas",
          password: PASSWORD,
          remember: false,
        });
        assert.equal(state.problem, "invalid-answer");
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
  const waiting = (h: ReturnType<typeof makeHarness>) => {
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
