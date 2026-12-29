import { assert, describe, it } from "@effect/vitest";
import type { DesktopVpnAction, DesktopVpnReason } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { idleReport, storedProfile } from "./test/vpnFakes.ts";
import { makeSessionFixture, type SessionFixture } from "./test/vpnUnitFixtures.ts";
import type { HelperStatusReport } from "./VpnHelperProtocol.ts";
import { VpnFederatedSignInError, type VpnFederatedSignInFailure } from "./VpnPorts.ts";

const PASSWORD = "p4ss-word-for-test";
const USER = "alice-for-test";
const CONFIRMED = "2026-01-02T00:00:00.000Z";
const STORED = storedProfile({
  hostsConfirmedAt: CONFIRMED,
  credentials: "stored",
  secrets: { username: Redacted.make(USER), password: Redacted.make(PASSWORD) },
});

const asking = (kind: "auth" | "private_key" | "dynamic_challenge", challenge: string | null) =>
  ({
    ...idleReport,
    state: "awaiting_input",
    prompt: { kind, challenge, echo: false },
  }) satisfies HelperStatusReport;

const phaseOf = (fixture: SessionFixture) => fixture.session.connectionOf("atlas").phase;

// A confirmed profile that is connecting and now waiting for the person's answer.
const waitingFor = (fixture: SessionFixture, report: HelperStatusReport) =>
  Effect.gen(function* () {
    yield* fixture.session.connect("atlas");
    fixture.helper.report = report;
    yield* fixture.session.refresh;
  });

const answerWith = (extra: Partial<Extract<DesktopVpnAction, { action: "answer" }>>) =>
  ({ action: "answer", profileId: "atlas", remember: true, ...extra }) as Extract<
    DesktopVpnAction,
    { action: "answer" }
  >;

const unconfirmed = { profiles: [storedProfile()] };
const confirmed = { profiles: [storedProfile({ hostsConfirmedAt: CONFIRMED })] };

describe("VpnSession first connection", () => {
  it.effect("asks once, naming the servers, and records that it happened", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: unconfirmed });
      yield* fixture.session.connect("atlas");
      assert.deepStrictEqual(fixture.dialogs.confirm.asked, [
        { kind: "first-connect", name: "atlas", hosts: ["vpn.example.com"] },
      ]);
      assert.equal(fixture.requests.at(-1)?.type, "start");
      assert.equal(typeof fixture.saved.at(-1)?.profiles[0]?.hostsConfirmedAt, "string");

      yield* fixture.session.disconnect("atlas");
      fixture.helper.report = idleReport;
      yield* fixture.session.refresh;
      yield* fixture.session.connect("atlas");
      assert.equal(fixture.dialogs.confirm.asked.length, 1);
    }),
  );

  it.effect("never sends start, and records nothing, when the person declines", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: unconfirmed });
      fixture.dialogs.confirm.firstConnect = false;
      yield* fixture.session.connect("atlas");
      assert.equal(
        fixture.requests.some((request) => request.type === "start"),
        false,
      );
      assert.equal(phaseOf(fixture), "disconnected");
      assert.equal(fixture.saved.length, 0);
      yield* fixture.session.connect("atlas");
      assert.equal(fixture.dialogs.confirm.asked.length, 2);
    }),
  );

  it.effect("does not ask before the helper is approved", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: unconfirmed,
        helperStatus: "approval-pending",
      });
      yield* fixture.session.connect("atlas");
      assert.equal(fixture.memory.problem, "helper-not-approved");
      assert.equal(fixture.dialogs.confirm.asked.length, 0);
    }),
  );
});

describe("VpnSession answer", () => {
  it.effect("answers over the helper and remembers an account answer when asked", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("auth", null));
      assert.equal(phaseOf(fixture), "awaiting-input");
      yield* fixture.session.answer(answerWith({ username: USER, password: PASSWORD }));
      const sent = fixture.requests.at(-1);
      assert.equal(sent?.type, "answer");
      assert.equal(
        sent?.type === "answer" && sent.password ? Redacted.value(sent.password) : "",
        PASSWORD,
      );
      const kept = fixture.saved.at(-1)?.profiles[0];
      assert.equal(kept?.credentials, "stored");
      const password = kept?.secrets?.password;
      assert.equal(password === undefined ? "" : Redacted.value(password), PASSWORD);
    }),
  );

  it.effect("does not remember a key passphrase", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("private_key", null));
      yield* fixture.session.answer(answerWith({ password: "key-passphrase-for-test" }));
      assert.equal(fixture.requests.at(-1)?.type, "answer");
      assert.equal(phaseOf(fixture), "connecting");
      assert.isNull(fixture.saved.at(-1)?.profiles[0]?.secrets);
    }),
  );

  it.effect("does not remember a dynamic challenge answer", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("dynamic_challenge", "Enter the code"));
      yield* fixture.session.answer(answerWith({ challengeResponse: "123456" }));
      assert.equal(fixture.requests.at(-1)?.type, "answer");
      assert.isNull(fixture.saved.at(-1)?.profiles[0]?.secrets);
      assert.equal(JSON.stringify(fixture.saved).includes("123456"), false);
    }),
  );

  it.effect("does not store a challenge answer given with the account prompt", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("auth", "Enter the code"));
      yield* fixture.session.answer(
        answerWith({ username: USER, password: PASSWORD, challengeResponse: "123456" }),
      );
      const saved = JSON.stringify(fixture.saved.at(-1));
      assert.equal(saved.includes("123456"), false);
      assert.equal(
        "challengeResponse" in (fixture.saved.at(-1)?.profiles[0]?.secrets ?? {}),
        false,
      );
    }),
  );

  it.effect("refuses an answer when nothing is waiting for one", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* fixture.session.answer(answerWith({ password: PASSWORD, remember: false }));
      assert.equal(fixture.memory.problem, "invalid-answer");
      assert.equal(fixture.requests.length, 0);
    }),
  );
});

describe("VpnSession stored credentials", () => {
  it.effect("answers the account prompt itself", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: { profiles: [STORED] } });
      yield* waitingFor(fixture, asking("auth", null));
      assert.equal(fixture.requests.at(-1)?.type, "answer");
      assert.equal(phaseOf(fixture), "connecting");
    }),
  );

  it.effect("asks the person again when the prompt carries a challenge", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: { profiles: [STORED] } });
      yield* waitingFor(fixture, asking("auth", "Enter the code"));
      assert.equal(
        fixture.requests.some((request) => request.type === "answer"),
        false,
      );
      assert.equal(phaseOf(fixture), "awaiting-input");
    }),
  );

  it.effect("asks the person for a key passphrase even when credentials are stored", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: { profiles: [STORED] } });
      yield* waitingFor(fixture, asking("private_key", null));
      assert.equal(
        fixture.requests.some((request) => request.type === "answer"),
        false,
      );
      assert.equal(phaseOf(fixture), "awaiting-input");
    }),
  );
});

const SIGN_IN_URL = "https://portal.sso.example.com/saml/assertion/abc?SAMLRequest=fVJN";
const SAML_ANSWER = "saml-answer-for-test";

const federatedAsk = (
  kind: "auth" | "private_key" | "dynamic_challenge" = "dynamic_challenge",
) => ({
  ...asking(kind, kind === "dynamic_challenge" ? SIGN_IN_URL : null),
  federated: true,
});

// A browser sign-in the test steers: what it does, how often it ran, and whether it was cut short.
const makeSignIn = (
  behaviour: (input: {
    readonly challenge: Redacted.Redacted<string> | null;
  }) => Effect.Effect<Redacted.Redacted<string>, VpnFederatedSignInError> = () =>
    Effect.succeed(Redacted.make(SAML_ANSWER)),
) => {
  const control = {
    started: Deferred.makeUnsafe<void>(),
    runs: 0,
    interrupted: false,
    challenges: [] as Array<string | null>,
  };
  const run = (input: { readonly challenge: Redacted.Redacted<string> | null }) => {
    control.runs += 1;
    control.challenges.push(input.challenge === null ? null : Redacted.value(input.challenge));
    return Deferred.succeed(control.started, undefined).pipe(
      Effect.andThen(behaviour(input)),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          control.interrupted = true;
        }),
      ),
    );
  };
  return { control, service: { run } };
};

const answersSent = (fixture: SessionFixture) =>
  fixture.requests.filter((request) => request.type === "answer");
const stopsSent = (fixture: SessionFixture) =>
  fixture.requests.filter((request) => request.type === "stop");
// The sign-in runs in its own fiber: let it, and what it queued behind the lock, finish.
const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 6; turn += 1) yield* Effect.yieldNow;
});

describe("#447/AC-5 VpnSession browser sign-in", () => {
  it.effect("keeps polling and lets Cancel through while the person signs in", () =>
    Effect.gen(function* () {
      const signIn = makeSignIn(() => Effect.never);
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: signIn.service,
      });
      yield* waitingFor(fixture, federatedAsk());
      assert.equal(phaseOf(fixture), "awaiting-browser");
      yield* Deferred.await(signIn.control.started);
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "awaiting-browser");
      yield* fixture.session.disconnect("atlas");
      assert.equal(signIn.control.interrupted, true);
      assert.equal(stopsSent(fixture).length, 1);
      assert.equal(answersSent(fixture).length, 0);
    }),
  );

  it.effect("hands the helper what the sign-in returns, and shows connecting", () =>
    Effect.gen(function* () {
      const signIn = makeSignIn();
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: signIn.service,
      });
      yield* waitingFor(fixture, federatedAsk());
      yield* settle;
      const [answer] = answersSent(fixture);
      assert.equal(answer?.type === "answer" ? answer.prompt : "", "dynamic_challenge");
      assert.equal(
        answer?.type === "answer"
          ? Redacted.value(answer.challengeResponse ?? Redacted.make(""))
          : "",
        SAML_ANSWER,
      );
      assert.equal(phaseOf(fixture), "connecting");
      assert.deepStrictEqual(signIn.control.challenges, [SIGN_IN_URL]);
    }),
  );

  it.effect("ends a second challenge before the tunnel is up as a refused sign-in", () =>
    Effect.gen(function* () {
      const signIn = makeSignIn();
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: signIn.service,
      });
      yield* waitingFor(fixture, federatedAsk());
      yield* settle;
      fixture.helper.report = federatedAsk();
      yield* fixture.session.refresh;
      yield* settle;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "sign_in_refused",
      });
      assert.equal(signIn.control.runs, 1);
      assert.equal(stopsSent(fixture).length, 1);
    }),
  );

  it.effect("runs the browser flow again when a connected tunnel re-authenticates", () =>
    Effect.gen(function* () {
      const signIn = makeSignIn();
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: signIn.service,
      });
      yield* waitingFor(fixture, federatedAsk());
      yield* settle;
      fixture.helper.report = { ...idleReport, federated: true, state: "connected" };
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "connected");
      fixture.helper.report = federatedAsk();
      yield* fixture.session.refresh;
      yield* settle;
      assert.equal(signIn.control.runs, 2);
      assert.equal(answersSent(fixture).length, 2);
      assert.equal(phaseOf(fixture), "reconnecting");
    }),
  );

  it.effect("keeps the original drop time when the sign-in answers during a reconnect", () =>
    Effect.gen(function* () {
      const signIn = makeSignIn();
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: signIn.service,
      });
      yield* waitingFor(fixture, { ...idleReport, federated: true, state: "connected" });
      yield* TestClock.adjust("10 seconds");
      fixture.helper.report = { ...idleReport, federated: true, state: "connecting" };
      yield* fixture.session.refresh;
      const droppedAt = fixture.session.connectionOf("atlas");
      assert.equal(droppedAt.phase, "reconnecting");
      yield* TestClock.adjust("10 seconds");
      fixture.helper.report = federatedAsk();
      yield* fixture.session.refresh;
      yield* settle;
      assert.equal(signIn.control.runs, 1);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), droppedAt);
    }),
  );

  it.effect("marks a refused sign-in during a reconnect as a dropped link", () =>
    Effect.gen(function* () {
      const signIn = makeSignIn();
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: signIn.service,
      });
      yield* waitingFor(fixture, { ...idleReport, federated: true, state: "connected" });
      fixture.helper.report = federatedAsk();
      yield* fixture.session.refresh;
      yield* settle;
      fixture.helper.report = federatedAsk();
      yield* fixture.session.refresh;
      yield* settle;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "sign_in_refused",
        dropped: true,
      });
    }),
  );

  it.effect("never asks a federated session for an account: it stops and ends refused", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: { profiles: [STORED] },
        federated: makeSignIn().service,
      });
      yield* waitingFor(fixture, federatedAsk("auth"));
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "sign_in_refused",
      });
      assert.equal(stopsSent(fixture).length, 1);
      assert.equal(answersSent(fixture).length, 0);
    }),
  );

  it.effect("still asks a federated session for a key passphrase", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: makeSignIn().service,
      });
      yield* waitingFor(fixture, federatedAsk("private_key"));
      assert.equal(phaseOf(fixture), "awaiting-input");
    }),
  );

  const endings: ReadonlyArray<readonly [VpnFederatedSignInFailure, DesktopVpnReason]> = [
    ["unavailable", "federated_unavailable"],
    ["port_busy", "sign_in_port_busy"],
    ["timed_out", "sign_in_timed_out"],
    ["refused", "sign_in_refused"],
  ];
  it.effect.each(endings)(
    "ends as the closed reason, and stops the engine, when the sign-in is %s",
    ([failure, reason]) =>
      Effect.gen(function* () {
        const fixture = yield* makeSessionFixture({
          storedDocument: confirmed,
          federated: makeSignIn(() => Effect.fail(new VpnFederatedSignInError({ reason: failure })))
            .service,
        });
        yield* waitingFor(fixture, federatedAsk());
        yield* settle;
        assert.deepStrictEqual(fixture.session.connectionOf("atlas"), { phase: "error", reason });
        assert.equal(stopsSent(fixture).length, 1);
        assert.equal(answersSent(fixture).length, 0);
      }),
  );

  it.effect("ends as unavailable, and not stuck, when the sign-in itself breaks", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: makeSignIn(() => Effect.die("broken")).service,
      });
      yield* waitingFor(fixture, federatedAsk());
      yield* settle;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "federated_unavailable",
      });
    }),
  );

  it.effect("keeps the sign-in URL and the answer out of the state and the logs", () => {
    const logged: string[] = [];
    const logger = Logger.make(({ message }) => {
      logged.push(JSON.stringify(message));
    });
    return Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: makeSignIn().service,
      });
      yield* waitingFor(fixture, federatedAsk());
      const during = JSON.stringify(fixture.session.connectionOf("atlas"));
      yield* settle;
      const everything = [
        during,
        JSON.stringify(fixture.session.connectionOf("atlas")),
        ...logged,
      ].join("\n");
      assert.notInclude(everything, "portal.sso.example.com");
      assert.notInclude(everything, SAML_ANSWER);
    }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });
});

describe("#447/AC-5 VpnSession engine left running", () => {
  // A sign-in that has its answer but waits for the test, so the helper can be broken first.
  const gatedSignIn = () => {
    const gate = Deferred.makeUnsafe<void>();
    const signIn = makeSignIn(() =>
      Deferred.await(gate).pipe(Effect.as(Redacted.make(SAML_ANSWER))),
    );
    return { signIn, release: Deferred.succeed(gate, undefined) };
  };

  it.effect("stops the engine when the answer cannot be delivered", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: makeSignIn().service,
      });
      fixture.helper.unreachableOn = ["answer"];
      yield* waitingFor(fixture, federatedAsk());
      yield* settle;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "helper_unreachable",
      });
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("stops the engine when the helper refuses the answer", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: makeSignIn().service,
      });
      fixture.helper.errorOn = { answer: "no_prompt" };
      yield* waitingFor(fixture, federatedAsk());
      yield* settle;
      assert.equal(phaseOf(fixture), "error");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  // The helper goes away between the sign-in and the answer: the answer and the stop both fail.
  const strandedEngine = Effect.gen(function* () {
    const { signIn, release } = gatedSignIn();
    const fixture = yield* makeSessionFixture({
      storedDocument: confirmed,
      federated: signIn.service,
    });
    yield* waitingFor(fixture, federatedAsk());
    yield* Deferred.await(signIn.control.started);
    fixture.helper.unreachable = true;
    yield* release;
    yield* settle;
    fixture.helper.unreachable = false;
    return fixture;
  });

  it.effect("remembers the stranded engine, and stops it on the next Disconnect", () =>
    Effect.gen(function* () {
      const fixture = yield* strandedEngine;
      assert.equal(phaseOf(fixture), "error");
      assert.equal(fixture.memory.engineMayRun, "atlas");
      assert.equal(stopsSent(fixture).length, 0);
      yield* fixture.session.disconnect("atlas");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
      assert.isNull(fixture.memory.problem);
      assert.equal(phaseOf(fixture), "disconnected");
    }),
  );

  it.effect("keeps the mark when the Disconnect cannot reach the helper either", () =>
    Effect.gen(function* () {
      const fixture = yield* strandedEngine;
      fixture.helper.unreachable = true;
      yield* fixture.session.disconnect("atlas");
      assert.equal(fixture.memory.engineMayRun, "atlas");
      fixture.helper.unreachable = false;
      yield* fixture.session.disconnect("atlas");
      assert.isNull(fixture.memory.engineMayRun);
      assert.equal(stopsSent(fixture).length, 1);
    }),
  );

  it.effect("keeps the mark when the helper refuses the stop, and sends the stop again", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        federated: makeSignIn().service,
      });
      fixture.helper.errorOn = { answer: "no_prompt", stop: "too_many_connections" };
      yield* waitingFor(fixture, federatedAsk());
      yield* settle;
      assert.equal(phaseOf(fixture), "error");
      assert.equal(stopsSent(fixture).length, 1);
      assert.equal(fixture.memory.engineMayRun, "atlas");
      fixture.helper.errorOn = {};
      yield* fixture.session.disconnect("atlas");
      assert.equal(stopsSent(fixture).length, 2);
      assert.isNull(fixture.memory.engineMayRun);
      assert.equal(phaseOf(fixture), "disconnected");
    }),
  );

  it.effect("stops the stranded engine before the next Connect starts", () =>
    Effect.gen(function* () {
      const fixture = yield* strandedEngine;
      yield* fixture.session.connect("atlas");
      assert.deepStrictEqual(
        fixture.requests.map((request) => request.type),
        ["start", "status", "stop", "start"],
      );
      assert.isNull(fixture.memory.engineMayRun);
      assert.equal(phaseOf(fixture), "connecting");
    }),
  );

  it.effect(
    "ends Connect as busy while the stopped engine winds down, and the next try works",
    () =>
      Effect.gen(function* () {
        const fixture = yield* strandedEngine;
        fixture.helper.errorOn = { start: "busy" };
        yield* fixture.session.connect("atlas");
        assert.equal(fixture.memory.problem, "busy");
        assert.isNull(fixture.memory.engineMayRun);
        assert.equal(fixture.memory.session, null);
        fixture.helper.errorOn = {};
        yield* fixture.session.connect("atlas");
        assert.equal(phaseOf(fixture), "connecting");
      }),
  );

  it.effect("stops the engine when the status reply is lost", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* fixture.session.connect("atlas");
      fixture.helper.unreachableOn = ["status"];
      yield* fixture.session.refresh;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "helper_unreachable",
      });
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("remembers the engine when the status reply and the stop are both lost", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* fixture.session.connect("atlas");
      fixture.helper.unreachable = true;
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "error");
      assert.equal(fixture.memory.engineMayRun, "atlas");
      fixture.helper.unreachable = false;
      fixture.requests.length = 0;
      yield* fixture.session.connect("atlas");
      assert.deepStrictEqual(
        fixture.requests.map((request) => request.type),
        ["stop", "start"],
      );
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("stops the engine when the start reply is lost", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      fixture.helper.unreachableOn = ["start"];
      yield* fixture.session.connect("atlas");
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "helper_unreachable",
      });
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("remembers the engine when the start reply and the stop are both lost", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      fixture.helper.unreachable = true;
      yield* fixture.session.connect("atlas");
      assert.equal(phaseOf(fixture), "error");
      assert.equal(fixture.memory.engineMayRun, "atlas");
      fixture.helper.unreachable = false;
      yield* fixture.session.connect("atlas");
      assert.deepStrictEqual(
        fixture.requests.map((request) => request.type),
        ["stop", "start"],
      );
      assert.isNull(fixture.memory.engineMayRun);
      assert.equal(phaseOf(fixture), "connecting");
    }),
  );

  it.effect("stops the engine when the stored answer cannot be delivered", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: { profiles: [STORED] } });
      fixture.helper.unreachableOn = ["answer"];
      yield* waitingFor(fixture, asking("auth", null));
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "helper_unreachable",
      });
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("stops the engine when the helper refuses the stored answer", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: { profiles: [STORED] } });
      fixture.helper.errorOn = { answer: "no_prompt" };
      yield* waitingFor(fixture, asking("auth", null));
      assert.equal(phaseOf(fixture), "error");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("stops the engine when the person's answer cannot be delivered", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("auth", null));
      fixture.helper.unreachableOn = ["answer"];
      yield* fixture.session.answer(answerWith({ username: USER, password: PASSWORD }));
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "helper_unreachable",
      });
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("stops the engine when the helper refuses the person's answer", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("auth", null));
      fixture.helper.errorOn = { answer: "no_prompt" };
      yield* fixture.session.answer(answerWith({ username: USER, password: PASSWORD }));
      assert.equal(phaseOf(fixture), "error");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("keeps the session and sends no stop when the answer is invalid", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("auth", null));
      fixture.helper.errorOn = { answer: "invalid_answer" };
      yield* fixture.session.answer(answerWith({ username: USER, password: PASSWORD }));
      assert.equal(fixture.memory.problem, "invalid-answer");
      assert.equal(phaseOf(fixture), "awaiting-input");
      assert.equal(stopsSent(fixture).length, 0);
      assert.isNotNull(fixture.memory.session);
    }),
  );

  it.effect("stops the engine when the helper answers status with an error", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* fixture.session.connect("atlas");
      fixture.helper.errorOn = { status: "internal" };
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "error");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("sends no stop when the helper says nothing is running", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* fixture.session.connect("atlas");
      fixture.helper.errorOn = { status: "not_running" };
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "disconnected");
      assert.equal(stopsSent(fixture).length, 0);
      assert.isNull(fixture.memory.engineMayRun);
    }),
  );

  it.effect("never stops an engine this app did not start", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      fixture.helper.errorOn = { start: "busy" };
      yield* fixture.session.connect("atlas");
      assert.equal(fixture.memory.problem, "busy");
      yield* fixture.session.disconnect("atlas");
      assert.equal(fixture.memory.problem, "not-connected");
      assert.equal(stopsSent(fixture).length, 0);
    }),
  );
});

describe("VpnSession dropped links", () => {
  const failed = { ...idleReport, state: "failed", failure: "engine_exited" } as const;
  const up = { ...idleReport, state: "connected" } as const;

  it.effect("marks an error that ends a live connection as dropped", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, up);
      assert.equal(phaseOf(fixture), "connected");
      fixture.helper.report = failed;
      yield* fixture.session.refresh;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_exited",
        dropped: true,
      });
    }),
  );

  it.effect("marks an error that ends a reconnect as dropped", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, up);
      fixture.helper.report = { ...idleReport, state: "connecting" };
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "reconnecting");
      fixture.helper.report = failed;
      yield* fixture.session.refresh;
      assert.equal(fixture.session.connectionOf("atlas").phase, "error");
      assert.equal("dropped" in fixture.session.connectionOf("atlas"), true);
    }),
  );

  // A reconnect that stops to ask for a code: the drop must survive the prompt and the answer.
  const promptDuringReconnect = (fixture: SessionFixture) =>
    Effect.gen(function* () {
      yield* waitingFor(fixture, up);
      yield* TestClock.adjust("10 seconds");
      fixture.helper.report = { ...idleReport, state: "connecting" };
      yield* fixture.session.refresh;
      const droppedAt = fixture.session.connectionOf("atlas");
      assert.equal(droppedAt.phase, "reconnecting");
      yield* TestClock.adjust("10 seconds");
      fixture.helper.report = asking("dynamic_challenge", "Enter the code");
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "awaiting-input");
      return droppedAt;
    });

  it.effect("marks an error after a prompt during a reconnect as dropped", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* promptDuringReconnect(fixture);
      fixture.helper.report = failed;
      yield* fixture.session.refresh;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_exited",
        dropped: true,
      });
    }),
  );

  it.effect("goes back to reconnecting, with the original drop time, after the answer", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      const droppedAt = yield* promptDuringReconnect(fixture);
      yield* fixture.session.answer(answerWith({ challengeResponse: "123456", remember: false }));
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), droppedAt);
      fixture.helper.report = { ...idleReport, state: "connecting" };
      yield* fixture.session.refresh;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), droppedAt);
    }),
  );

  it.effect("stamps a new since, and forgets the drop, when the link comes back", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      const droppedAt = yield* promptDuringReconnect(fixture);
      yield* TestClock.adjust("10 seconds");
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      const back = fixture.session.connectionOf("atlas");
      assert.equal(back.phase, "connected");
      assert.notEqual(
        back.phase === "connected" ? back.since : "",
        droppedAt.phase === "reconnecting" ? droppedAt.since : "",
      );
      fixture.helper.report = { ...idleReport, state: "connecting" };
      yield* fixture.session.refresh;
      const again = fixture.session.connectionOf("atlas");
      assert.equal(again.phase, "reconnecting");
      assert.notEqual(
        again.phase === "reconnecting" ? again.since : "",
        droppedAt.phase === "reconnecting" ? droppedAt.since : "",
      );
    }),
  );

  it.effect("leaves dropped out of an error before the link was ever up", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, failed);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_exited",
      });
    }),
  );
});

describe("VpnSession after the app restarts", () => {
  const TUNNEL = "172.16.100.40";
  const up = { ...idleReport, state: "connected" } as const;
  const two = (activeProfileId?: string) => ({
    profiles: [
      storedProfile({ hostsConfirmedAt: CONFIRMED }),
      storedProfile({ id: "bravo", name: "bravo", hostsConfirmedAt: CONFIRMED }),
    ],
    ...(activeProfileId === undefined ? {} : { activeProfileId }),
  });

  it.effect(
    "records the profile whose engine started, and forgets it once the stop is confirmed",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
        yield* fixture.session.connect("atlas");
        assert.equal(fixture.saved.at(-1)?.activeProfileId, "atlas");
        yield* fixture.session.disconnect("atlas");
        fixture.helper.report = idleReport;
        yield* fixture.session.refresh;
        assert.isUndefined(fixture.saved.at(-1)?.activeProfileId);
      }),
  );

  it.effect("#899/AC-1 shows the live session as connected on the profile that started it", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: two("bravo"),
        addresses: new Set([TUNNEL]),
      });
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      const connection = fixture.session.connectionOf("bravo");
      assert.equal(connection.phase, "connected");
      assert.equal(connection.phase === "connected" ? connection.ip : "", TUNNEL);
      assert.equal(fixture.session.connectionOf("atlas").phase, "disconnected");
      assert.equal(fixture.memory.session?.profileId, "bravo");
    }),
  );

  it.effect("treats a live session nobody recorded as stray, even with a single profile", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: confirmed,
        addresses: new Set([TUNNEL]),
      });
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "disconnected");
      assert.isNull(fixture.memory.session);
      assert.isTrue(fixture.memory.strayEngine);
      yield* fixture.session.disconnect("atlas");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.problem);
    }),
  );

  const reattachable = { profiles: [STORED], activeProfileId: "atlas" };

  it.effect("stops a re-attached session that asks for an account, and never answers it", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: reattachable });
      fixture.helper.report = asking("auth", null);
      yield* fixture.session.refresh;
      assert.deepStrictEqual(
        fixture.requests.map((request) => request.type),
        ["status", "stop"],
      );
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "unknown",
      });
      assert.isNull(fixture.memory.session);
    }),
  );

  it.effect("stops a re-attached session that awaits the browser, and starts no sign-in", () =>
    Effect.gen(function* () {
      let signIns = 0;
      const fixture = yield* makeSessionFixture({
        storedDocument: reattachable,
        federated: {
          run: () =>
            Effect.suspend(() => {
              signIns += 1;
              return Effect.fail(new VpnFederatedSignInError({ reason: "unavailable" }));
            }),
        },
      });
      fixture.helper.report = federatedAsk();
      yield* fixture.session.refresh;
      yield* settle;
      assert.equal(signIns, 0);
      assert.deepStrictEqual(
        fixture.requests.map((request) => request.type),
        ["status", "stop"],
      );
      assert.equal(phaseOf(fixture), "error");
    }),
  );

  it.effect("shows no address when more than one tunnel could be the session's", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: two("bravo"),
        addresses: new Set([TUNNEL, "10.8.0.2"]),
      });
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      const connection = fixture.session.connectionOf("bravo");
      assert.equal(connection.phase === "connected" ? connection.ip : "", null);
    }),
  );

  it.effect("#899/AC-2 Disconnect stops the re-attached session through the helper", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: two("bravo") });
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      yield* fixture.session.disconnect("bravo");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.problem);
      assert.equal(fixture.session.connectionOf("bravo").phase, "disconnecting");
      fixture.helper.report = idleReport;
      yield* fixture.session.refresh;
      assert.equal(fixture.session.connectionOf("bravo").phase, "disconnected");
      assert.isNull(fixture.memory.session);
    }),
  );

  it.effect("lets any profile's Disconnect stop a live session whose profile is unknown", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: two() });
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      assert.equal(fixture.session.connectionOf("atlas").phase, "disconnected");
      assert.equal(fixture.session.connectionOf("bravo").phase, "disconnected");
      yield* fixture.session.disconnect("atlas");
      assert.equal(stopsSent(fixture).length, 1);
      assert.isNull(fixture.memory.problem);
    }),
  );

  it.effect("#899/AC-3 changes nothing when the helper runs no engine or cannot be reached", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: two("bravo") });
      yield* fixture.session.refresh;
      fixture.helper.unreachable = true;
      yield* fixture.session.refresh;
      assert.equal(fixture.session.connectionOf("bravo").phase, "disconnected");
      assert.isNull(fixture.memory.session);
      assert.equal(stopsSent(fixture).length, 0);
    }),
  );

  // The retired helper keeps a connected engine, so it never leaves and refuses every start.
  it.effect("#1015/AC-2 follows the live session when a retired helper refuses the start", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: two("bravo"),
        addresses: new Set([TUNNEL]),
      });
      fixture.helper.report = up;
      fixture.helper.errorOn = { start: "helper_replaced" };
      const connecting = yield* Effect.forkChild(fixture.session.connect("bravo"));
      yield* settle;
      yield* TestClock.adjust("15 seconds");
      yield* Fiber.join(connecting);
      const connection = fixture.session.connectionOf("bravo");
      assert.equal(connection.phase, "connected");
      assert.equal(connection.phase === "connected" ? connection.ip : "", TUNNEL);
      assert.equal(fixture.memory.session?.profileId, "bravo");
      assert.equal(stopsSent(fixture).length, 0);
      assert.equal(fixture.memory.document?.activeProfileId, "bravo");
    }),
  );

  it.effect("#1015/AC-2 leaves the other profile disconnected when it meets the live session", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: two("bravo") });
      fixture.helper.report = up;
      fixture.helper.errorOn = { start: "helper_replaced" };
      const connecting = yield* Effect.forkChild(fixture.session.connect("atlas"));
      yield* settle;
      yield* TestClock.adjust("15 seconds");
      yield* Fiber.join(connecting);
      assert.equal(fixture.session.connectionOf("atlas").phase, "disconnected");
      assert.equal(fixture.session.connectionOf("bravo").phase, "connected");
      assert.equal(fixture.memory.problem, "other-vpn-active");
    }),
  );

  it.effect("#899/AC-3 keeps the error of an engine that did not start", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      fixture.helper.errorOn = { start: "engine_unavailable" };
      yield* fixture.session.connect("atlas");
      yield* fixture.session.refresh;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_unavailable",
      });
      assert.isNull(fixture.memory.session);
    }),
  );
});

describe("VpnSession automatic reconnect", () => {
  const up = { ...idleReport, state: "connected" } as const;
  const failed = { ...idleReport, state: "failed", failure: "engine_exited" } as const;
  const startsSent = (fixture: SessionFixture) =>
    fixture.requests.filter((request) => request.type === "start").length;
  const stored = { profiles: [STORED] };

  // A link that was up and ends in error: the drop every case here starts from.
  const dropAfterUp = (fixture: SessionFixture) =>
    Effect.gen(function* () {
      yield* waitingFor(fixture, up);
      fixture.helper.report = failed;
      yield* fixture.session.refresh;
      return fixture.session.connectionOf("atlas");
    });

  it.effect("#957/AC-1 starts the same profile again after a drop, reading reconnecting", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      const dropped = yield* dropAfterUp(fixture);
      assert.equal(dropped.phase, "reconnecting");
      assert.equal(startsSent(fixture), 1);
      yield* TestClock.adjust("5 seconds");
      assert.equal(startsSent(fixture), 2);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), dropped);
      fixture.helper.report = asking("auth", null);
      yield* fixture.session.refresh;
      assert.equal(answersSent(fixture).length, 1);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), dropped);
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "connected");
    }),
  );

  it.effect("#957/AC-1 reconnects a profile that needs no credentials", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({
        storedDocument: {
          profiles: [storedProfile({ hostsConfirmedAt: CONFIRMED, needsCredentials: false })],
        },
      });
      yield* dropAfterUp(fixture);
      yield* TestClock.adjust("5 seconds");
      assert.equal(startsSent(fixture), 2);
      assert.equal(phaseOf(fixture), "reconnecting");
    }),
  );

  it.effect(
    "#957/AC-2 leaves the profile disconnected when Disconnect cancels a pending reconnect",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeSessionFixture({ storedDocument: stored });
        yield* dropAfterUp(fixture);
        assert.equal(phaseOf(fixture), "reconnecting");
        yield* fixture.session.disconnect("atlas");
        assert.equal(phaseOf(fixture), "disconnected");
        assert.isNull(fixture.memory.problem);
        yield* TestClock.adjust("10 minutes");
        assert.equal(startsSent(fixture), 1);
        assert.equal(phaseOf(fixture), "disconnected");
      }),
  );

  it.effect("#957/AC-2 never reconnects on its own after a Disconnect during an attempt", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      yield* dropAfterUp(fixture);
      yield* TestClock.adjust("5 seconds");
      assert.equal(startsSent(fixture), 2);
      yield* fixture.session.disconnect("atlas");
      fixture.helper.report = failed;
      yield* fixture.session.refresh;
      fixture.helper.report = idleReport;
      yield* TestClock.adjust("10 minutes");
      assert.equal(startsSent(fixture), 2);
      assert.notEqual(phaseOf(fixture), "reconnecting");
    }),
  );

  it.effect("#957/AC-3 leaves a federated profile in its dropped error and opens no browser", () =>
    Effect.gen(function* () {
      const signIn = makeSignIn();
      const fixture = yield* makeSessionFixture({
        storedDocument: {
          profiles: [
            storedProfile({
              hostsConfirmedAt: CONFIRMED,
              federated: true,
              needsCredentials: false,
            }),
          ],
        },
        federated: signIn.service,
      });
      yield* dropAfterUp(fixture);
      yield* TestClock.adjust("10 minutes");
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_exited",
        dropped: true,
      });
      assert.equal(startsSent(fixture), 1);
      assert.equal(signIn.control.runs, 0);
    }),
  );

  it.effect("#957/AC-3 leaves a profile with no stored credentials in its dropped error", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* dropAfterUp(fixture);
      yield* TestClock.adjust("10 minutes");
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_exited",
        dropped: true,
      });
      assert.equal(startsSent(fixture), 1);
    }),
  );

  it.effect("#957/AC-3 stops an attempt that meets a prompt storage cannot answer", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      yield* dropAfterUp(fixture);
      yield* TestClock.adjust("5 seconds");
      fixture.helper.report = asking("auth", "Enter the code");
      yield* fixture.session.refresh;
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_exited",
        dropped: true,
      });
      assert.equal(answersSent(fixture).length, 0);
      assert.equal(stopsSent(fixture).length, 1);
      yield* TestClock.adjust("10 minutes");
      assert.equal(startsSent(fixture), 2);
    }),
  );

  it.effect("#957/AC-3 makes no further attempt once the password is rejected", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      yield* dropAfterUp(fixture);
      yield* TestClock.adjust("5 seconds");
      assert.equal(startsSent(fixture), 2);
      fixture.helper.report = { ...idleReport, state: "failed", failure: "auth_failed" };
      yield* fixture.session.refresh;
      yield* TestClock.adjust("10 minutes");
      assert.equal(startsSent(fixture), 2);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "auth_failed",
        dropped: true,
      });
    }),
  );

  it.effect("#957/AC-4 tries three times with a growing delay, then stays in error", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      yield* dropAfterUp(fixture);
      fixture.helper.errorOn = { start: "engine_unavailable" };
      yield* TestClock.adjust("4 seconds");
      assert.equal(startsSent(fixture), 1);
      yield* TestClock.adjust("1 second");
      assert.equal(startsSent(fixture), 2);
      assert.equal(phaseOf(fixture), "reconnecting");
      yield* TestClock.adjust("14 seconds");
      assert.equal(startsSent(fixture), 2);
      yield* TestClock.adjust("1 second");
      assert.equal(startsSent(fixture), 3);
      yield* TestClock.adjust("45 seconds");
      assert.equal(startsSent(fixture), 4);
      yield* TestClock.adjust("10 minutes");
      assert.equal(startsSent(fixture), 4);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "engine_unavailable",
        dropped: true,
      });
    }),
  );

  it.effect("#957/AC-4 hands the profile back to the person after the give-up", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      yield* dropAfterUp(fixture);
      fixture.helper.errorOn = { start: "engine_unavailable" };
      yield* TestClock.adjust("10 minutes");
      fixture.helper.errorOn = {};
      yield* waitingFor(fixture, asking("auth", "Enter the code"));
      assert.equal(phaseOf(fixture), "awaiting-input");
    }),
  );

  it.effect("#957/AC-2 lets the person's own Connect take over a pending reconnect", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      yield* dropAfterUp(fixture);
      yield* fixture.session.connect("atlas");
      assert.equal(phaseOf(fixture), "connecting");
      assert.isNull(fixture.memory.reconnect);
      yield* TestClock.adjust("10 minutes");
      assert.equal(startsSent(fixture), 2);
      assert.equal(phaseOf(fixture), "connecting");
    }),
  );

  it.effect("#957/AC-4 counts the attempts afresh once the link has been up again", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: stored });
      yield* dropAfterUp(fixture);
      yield* TestClock.adjust("5 seconds");
      fixture.helper.report = up;
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "connected");
      fixture.helper.report = failed;
      yield* fixture.session.refresh;
      assert.equal(phaseOf(fixture), "reconnecting");
      fixture.helper.errorOn = { start: "engine_unavailable" };
      yield* TestClock.adjust("10 minutes");
      assert.equal(startsSent(fixture), 5);
      assert.equal(phaseOf(fixture), "error");
    }),
  );

  it.effect(
    "#957/AC-5 logs each attempt and the give-up with the profile, attempt and reason only",
    () => {
      const logged: Array<{ readonly level: string; readonly message: unknown }> = [];
      const logger = Logger.make(({ logLevel, message }) => {
        logged.push({ level: logLevel, message });
      });
      return Effect.gen(function* () {
        const fixture = yield* makeSessionFixture({ storedDocument: stored });
        yield* dropAfterUp(fixture);
        fixture.helper.errorOn = { start: "engine_unavailable" };
        yield* TestClock.adjust("10 minutes");
        const info = logged.filter((entry) => entry.level === "Info");
        assert.equal(info.length, 4);
        const fields = info.map((entry) =>
          Array.isArray(entry.message) ? entry.message[1] : null,
        );
        assert.deepStrictEqual(fields, [
          { profileId: "atlas", attempt: 1, reason: "engine_exited" },
          { profileId: "atlas", attempt: 2, reason: "engine_unavailable" },
          { profileId: "atlas", attempt: 3, reason: "engine_unavailable" },
          { profileId: "atlas", attempt: 3, reason: "engine_unavailable" },
        ]);
        const everything = JSON.stringify(logged.map((entry) => entry.message));
        assert.notInclude(everything, USER);
        assert.notInclude(everything, PASSWORD);
        assert.notInclude(everything, "vpn.example.com");
      }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
    },
  );
});

describe("#1014/AC-1 VpnSession after a helper handover", () => {
  const startsSent = (fixture: SessionFixture) =>
    fixture.requests.filter((request) => request.type === "start").length;

  // The helper that answers is the one an app update retired: it refuses the start and leaves.
  const refusedByRetiredHelper = Effect.gen(function* () {
    const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
    fixture.helper.errorOn = { start: "helper_replaced" };
    const connecting = yield* Effect.forkChild(fixture.session.connect("atlas"));
    yield* settle;
    return { fixture, connecting };
  });

  it.effect("starts again once the current helper answers after the retired one left", () =>
    Effect.gen(function* () {
      const { fixture, connecting } = yield* refusedByRetiredHelper;
      assert.equal(startsSent(fixture), 1);
      assert.equal(phaseOf(fixture), "connecting");
      fixture.helper.unreachableOn = ["status"];
      yield* TestClock.adjust("1 second");
      assert.equal(startsSent(fixture), 1);
      fixture.helper.unreachableOn = [];
      fixture.helper.errorOn = {};
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(connecting);
      assert.equal(startsSent(fixture), 2);
      assert.equal(phaseOf(fixture), "connecting");
      assert.equal(fixture.memory.session?.profileId, "atlas");
    }),
  );

  it.effect("shows the handover as its own error when the current helper never answers", () =>
    Effect.gen(function* () {
      const { fixture, connecting } = yield* refusedByRetiredHelper;
      fixture.helper.unreachable = true;
      yield* TestClock.adjust("14 seconds");
      assert.equal(phaseOf(fixture), "connecting");
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(connecting);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "helper_replaced",
      });
      assert.isNull(fixture.memory.session);
    }),
  );

  it.effect("tries the start only once more when the retired helper never leaves", () =>
    Effect.gen(function* () {
      const { fixture, connecting } = yield* refusedByRetiredHelper;
      yield* TestClock.adjust("15 seconds");
      yield* Fiber.join(connecting);
      assert.equal(startsSent(fixture), 2);
      assert.deepStrictEqual(fixture.session.connectionOf("atlas"), {
        phase: "error",
        reason: "helper_replaced",
      });
      yield* TestClock.adjust("10 minutes");
      assert.equal(startsSent(fixture), 2);
    }),
  );
});
