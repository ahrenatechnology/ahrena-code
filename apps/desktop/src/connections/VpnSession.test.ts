import { assert, describe, it } from "@effect/vitest";
import type { DesktopVpnAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { idleReport, storedProfile } from "./test/vpnFakes.ts";
import { makeSessionFixture, type SessionFixture } from "./test/vpnUnitFixtures.ts";
import type { HelperStatusReport } from "./VpnHelperProtocol.ts";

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
      assert.equal(fixture.saved.length, 0);
    }),
  );

  it.effect("does not remember a dynamic challenge answer", () =>
    Effect.gen(function* () {
      const fixture = yield* makeSessionFixture({ storedDocument: confirmed });
      yield* waitingFor(fixture, asking("dynamic_challenge", "Enter the code"));
      yield* fixture.session.answer(answerWith({ challengeResponse: "123456" }));
      assert.equal(fixture.requests.at(-1)?.type, "answer");
      assert.equal(fixture.saved.length, 0);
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
