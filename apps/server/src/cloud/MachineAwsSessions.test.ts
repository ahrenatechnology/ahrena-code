import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  CODE_URI,
  LOGIN_OUTPUT,
  PORTAL_HOST,
  withMachine,
  type Fake,
} from "../../testkit/MachineAwsHarness.ts";
import type * as MachineAwsSessions from "./MachineAwsSessions.ts";

it.layer(NodeServices.layer)("MachineAwsSessions", (it) => {
  it.effect("#549/AC-1 reports dev valid and ops expired with their facts and no token", () =>
    withMachine({ version: "aws-cli/2.22.1 Python/3.12" }, (_fake, service) =>
      Effect.gen(function* () {
        const view = yield* service.view;
        const [dev, ops] = view.sessions;
        assert.strictEqual(view.state, "expired");
        assert.deepStrictEqual(view.cli, { found: true, version: 2, deviceCodeSupported: true });
        assert.deepStrictEqual([dev?.name, dev?.state, dev?.expiresAt], ["dev", "valid", null]);
        assert.deepStrictEqual(
          [ops?.name, ops?.kind, ops?.state, ops?.startUrlHost, ops?.region, ops?.expiresAt],
          ["ops", "sso-session", "expired", PORTAL_HOST, "us-east-2", "2026-01-01T00:00:00.000Z"],
        );
        assert.deepStrictEqual(ops?.profiles, [
          { name: "ops-admin", region: "us-east-2", accountId: "111111111111", roleName: "Admin" },
        ]);
        assert.notMatch(JSON.stringify(view), /SECRET|start"|"deviceCode"/);
      }),
    ),
  );

  it.effect("#1017/AC-2 says whether each session's token is refreshable, and nothing of it", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (_fake, service) =>
      Effect.gen(function* () {
        const view = yield* service.view;
        const [dev, ops] = view.sessions;
        assert.deepStrictEqual([dev?.refreshable, ops?.refreshable], [false, true]);
        assert.notMatch(JSON.stringify(view), /SECRET/);
      }),
    ),
  );

  it.effect(
    "#549/AC-4 names why the config file failed by a reason code, never by its own text",
    () =>
      withMachine(
        { version: "aws-cli/2.22.1" },
        (_fake, service) =>
          Effect.gen(function* () {
            const view = yield* service.view;
            assert.deepStrictEqual(view.configFile, {
              status: "error",
              error: { line: 1, reason: "invalid-section-header" },
            });
          }),
        "[profile a\nregion = x\n",
      ),
  );

  it.effect("does not probe before the first read and then at most every five minutes", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (fake, service) =>
      Effect.gen(function* () {
        assert.strictEqual(fake.calls.length, 0);
        yield* service.view;
        assert.strictEqual(fake.probesOf().length, 2);
        yield* TestClock.adjust("4 minutes");
        yield* service.view;
        assert.strictEqual(fake.probesOf().length, 2);
        yield* TestClock.adjust("2 minutes");
        yield* service.view;
        assert.strictEqual(fake.probesOf().length, 4);
      }),
    ),
  );

  it.effect(
    "#549/AC-2 signs in by device code: exact argv, only link, code and expiry out, nothing logged",
    () =>
      withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (fake, service, logs) =>
        Effect.gen(function* () {
          const startedMs = yield* Clock.currentTimeMillis;
          const started = yield* service.startLogin("ops");
          assert.strictEqual(started.kind, "started");
          yield* Deferred.await(fake.outputConsumed);
          const again = yield* service.signIn("ops");
          assert.strictEqual(again.kind, "already-running");
          assert.strictEqual(fake.loginsOf().length, 1);

          const [login] = fake.loginsOf();
          assert.strictEqual(login?.command, "aws");
          assert.deepStrictEqual(login?.args, [
            "sso",
            "login",
            "--sso-session",
            "ops",
            "--use-device-code",
            "--no-browser",
          ]);
          assert.notStrictEqual(login?.options["shell"], true);
          assert.strictEqual(login?.options["stdin"], "ignore");
          assert.strictEqual(login?.options["detached"], true);
          assert.strictEqual(login?.options["killSignal"], "SIGTERM");

          const answered = again.kind === "refused" ? null : again.login;
          assert.deepStrictEqual(answered?.deviceCode, {
            verificationUri: CODE_URI,
            userCode: "ABCD-EFGH",
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedMs + 300_000)),
          });
          const running = (yield* service.view).sessions[1]?.login;
          assert.strictEqual(running?.state, "running");
          assert.notProperty(running, "deviceCode");

          fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
          yield* Deferred.succeed(fake.loginExit, 0);
          yield* service.awaitLogin("ops");
          const done = yield* service.view;
          assert.strictEqual(done.sessions[1]?.login.state, "succeeded");
          assert.strictEqual(done.sessions[1]?.state, "valid");
          assert.notMatch(logs.join("\n"), /ABCD-EFGH|111111111111|SECRET|device\?user_code/);
        }),
      ),
  );

  it.effect("#549/AC-2 drops a code whose link is not on the session's portal", () =>
    withMachine(
      {
        version: "aws-cli/2.22.1",
        loginOutput: `https://other-portal.awsapps.com/start/#/device\nABCD-EFGH\n`,
      },
      (fake, service) =>
        Effect.gen(function* () {
          const started = yield* service.signIn("ops");
          yield* Deferred.await(fake.outputConsumed);
          const login = started.kind === "refused" ? null : started.login;
          assert.strictEqual(login?.state, "running");
          assert.strictEqual(login?.deviceCode, null);
        }),
    ),
  );

  it.effect("cancel and the 300 s timeout end the process through its scope", () =>
    withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (fake, service) =>
      Effect.gen(function* () {
        yield* service.startLogin("ops");
        yield* Deferred.await(fake.outputConsumed);
        const canceled = yield* service.cancelLogin("ops");
        assert.strictEqual(canceled.kind === "canceled" && canceled.login.state, "canceled");
        assert.strictEqual(fake.loginsOf()[0]?.closed, true);
        assert.deepStrictEqual(yield* service.cancelLogin("ops"), { kind: "not-running" });
        assert.deepStrictEqual(yield* service.cancelLogin("nope"), { kind: "unknown" });

        yield* service.startLogin("ops");
        yield* TestClock.adjust("300 seconds");
        yield* service.awaitLogin("ops");
        assert.strictEqual(fake.loginsOf()[1]?.closed, true);
        assert.strictEqual((yield* service.view).sessions[1]?.login.state, "timed-out");
      }),
    ),
  );

  it.effect("refuses a sign-in it cannot run and leaks nothing of why", () =>
    Effect.gen(function* () {
      const refusal = (
        version: string | null,
        name: string,
        config?: string,
        breakAfter?: string,
      ) =>
        withMachine(
          { version },
          (_fake, service, logs, rewriteConfig) =>
            Effect.gen(function* () {
              if (breakAfter !== undefined) {
                yield* service.view;
                yield* rewriteConfig(breakAfter);
              }
              const result = yield* service.startLogin(name);
              const seen =
                JSON.stringify(result) + JSON.stringify(yield* service.view) + logs.join("");
              assert.notInclude(seen, "SPAWN-FAILURE-TEXT");
              assert.notInclude(seen, "/secret/path");
              return result;
            }),
          config,
        );
      assert.deepStrictEqual(await_(yield* refusal("aws-cli/2.22.1", "nope")), "unknown");
      assert.deepStrictEqual(await_(yield* refusal(null, "ops")), "cli-missing");
      assert.deepStrictEqual(await_(yield* refusal("aws-cli/1.32.0", "ops")), "cli-unsupported");
      assert.deepStrictEqual(
        await_(yield* refusal("aws-cli/2.21.9", "ops")),
        "device-code-unsupported",
      );
      assert.deepStrictEqual(
        await_(
          yield* refusal(
            "aws-cli/2.22.1",
            "--debug",
            "[sso-session --debug]\nsso_start_url = https://a.awsapps.com/start\nsso_region = us-east-2\n",
          ),
        ),
        "name-not-supported",
      );
      assert.deepStrictEqual(
        await_(yield* refusal("aws-cli/2.22.1", "ops", undefined, "[profile a\nregion = x\n")),
        "invalid-file",
      );
    }),
  );

  it.effect(
    "#931/AC-1 renews near expiry without a browser, once, and the session reads valid",
    () =>
      withMachine({ version: "aws-cli/2.22.1" }, (fake, service) =>
        Effect.gen(function* () {
          fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
          yield* TestClock.setTime(OPS_EXPIRES_MS - 30 * 60_000);
          yield* minutes(5);
          assert.strictEqual(fake.probesOf().length, 0, "nothing renews far from the expiry");
          yield* minutes(20);
          yield* until(() => fake.probesOf().length > 0);
          assert.deepStrictEqual(
            fake.probesOf().map((call) => call.args),
            [["sts", "get-caller-identity", "--profile", "ops-admin", "--output", "json"]],
          );
          assert.strictEqual(fake.loginsOf().length, 0, "no browser and no device code");
          assert.strictEqual(fake.probesOf()[0]?.options["stdout"], "ignore");
          const ops = (yield* service.view).sessions[1];
          assert.deepStrictEqual([ops?.state, ops?.renewal], ["valid", "silent"]);
        }),
      ),
  );

  it.effect("#931/AC-2 an expired portal session reads needs-login once, with no retry loop", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (fake, service, logs) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(OPS_EXPIRES_MS - 5 * 60_000);
        yield* minutes(1);
        yield* until(() => fake.probesOf().length > 0);
        assert.strictEqual(fake.probesOf().length, 1);
        yield* minutes(30);
        assert.strictEqual(fake.probesOf().length, 1, "a failed renewal is not retried");
        assert.strictEqual(fake.loginsOf().length, 0);
        const ops = (yield* service.view).sessions[1];
        assert.strictEqual(ops?.renewal, "needs-login");
        assert.strictEqual(ops?.login.state, "idle");
        assert.notMatch(logs.join("\n"), /SECRET|Error loading SSO Token/);
      }),
    ),
  );

  it.effect("#931/AC-2 a legacy profile reads needs-login and is never renewed silently", () =>
    withMachine(
      { version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT },
      (fake, service) =>
        Effect.gen(function* () {
          const legacy = (yield* service.view).sessions.find((s) => s.name === "old");
          assert.deepStrictEqual([legacy?.kind, legacy?.renewal], ["legacy", "needs-login"]);
          const before = fake.probesOf().length;
          const result = yield* service.signInAll("old");
          assert.strictEqual(result.kind, "started");
          assert.strictEqual(
            fake.probesOf().length,
            before,
            "no silent attempt on a legacy profile",
          );
          assert.strictEqual(fake.loginsOf().length, 1);
        }),
      `[profile old]\nsso_start_url = https://${PORTAL_HOST}/start\nsso_region = us-east-2\nsso_account_id = 111111111111\nsso_role_name = Admin\n`,
    ),
  );

  it.effect("#931/AC-3 sign-in-to-all renews every profile of the session silently first", () =>
    withMachine(
      { version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT },
      (fake, service) =>
        Effect.gen(function* () {
          fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
          fake.probeCodes.set("ops-read", { code: 0, stderr: "" });
          const renewed = yield* service.signInAll("ops");
          assert.strictEqual(renewed.kind, "renewed");
          assert.deepStrictEqual(
            fake.probesOf().map((call) => call.args[3]),
            ["ops-admin", "ops-read"],
          );
          assert.strictEqual(fake.loginsOf().length, 0);

          fake.probeCodes.set("ops-read", { code: 255, stderr: "Token has expired" });
          const fallback = yield* service.signInAll("ops");
          assert.strictEqual(fallback.kind, "started");
          assert.strictEqual(fake.loginsOf().length, 1, "the device-code sign-in only when needed");
          assert.deepStrictEqual(yield* service.signInAll("nope"), {
            kind: "refused",
            reason: "unknown",
          });
        }),
      `${OPS_CONFIG}\n[profile ops-read]\nsso_session = ops\nsso_account_id = 222222222222\nsso_role_name = Read\n`,
    ),
  );

  it.effect("#959/AC-1 calls again after the throttle while the token stays past its expiry", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (fake, _service, _logs, _rewrite, setOpsExpiry) =>
      Effect.gen(function* () {
        fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
        yield* expireIn(setOpsExpiry, -67 * 60_000);
        yield* minutesUntil(2, () => opsCalls(fake).length === 1);
        yield* minutes(13);
        assert.strictEqual(opsCalls(fake).length, 1, "no second call inside the throttle");
        yield* minutesUntil(5, () => opsCalls(fake).length === 2);
        assert.strictEqual(fake.loginsOf().length, 0, "no browser and no device code");
      }),
    ),
  );

  it.effect("#959/AC-2 calls for one session are never closer than the throttle", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (fake, _service, _logs, _rewrite, setOpsExpiry) =>
      Effect.gen(function* () {
        fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
        yield* expireIn(setOpsExpiry, 9 * 60_000);
        yield* minutesUntil(2, () => opsCalls(fake).length === 1);
        yield* minutes(50);
        const at = opsCalls(fake).map((call) => call.atMs);
        assert.isAtLeast(at.length, 3, "the call keeps coming while the token is not refreshed");
        for (const [index, ms] of at.slice(1).entries()) {
          assert.isAtLeast(ms - (at[index] ?? 0), RETRY_EVERY_MS);
        }
      }),
    ),
  );

  it.effect("#959/AC-3 an expired failure stops silent calls until a successful probe", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (fake, service, _logs, _rewrite, setOpsExpiry) =>
      Effect.gen(function* () {
        fake.probeCodes.set("ops-admin", {
          code: 255,
          stderr: "Token has expired and refresh failed",
        });
        yield* expireIn(setOpsExpiry, -67 * 60_000);
        yield* minutesUntil(2, () => opsCalls(fake).length === 1);
        yield* minutes(60);
        assert.strictEqual(opsCalls(fake).length, 1, "no silent call after needs-login");
        assert.strictEqual((yield* service.view).sessions[1]?.renewal, "needs-login");
        assert.strictEqual(opsCalls(fake).length, 2, "the view's own probe");

        fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
        yield* minutes(5);
        assert.strictEqual((yield* service.view).sessions[1]?.renewal, "silent");
        assert.strictEqual(opsCalls(fake).length, 3);
        yield* minutesUntil(3, () => opsCalls(fake).length === 4);
        assert.strictEqual(fake.loginsOf().length, 0);
      }),
    ),
  );

  it.effect("#959/AC-4 once expiresAt moves forward, the next call waits for the new window", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (fake, _service, _logs, _rewrite, setOpsExpiry) =>
      Effect.gen(function* () {
        fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
        yield* expireIn(setOpsExpiry, -67 * 60_000);
        yield* minutesUntil(2, () => opsCalls(fake).length === 1);
        const refreshedMs = yield* expireIn(setOpsExpiry, 8 * 60 * 60_000);
        yield* minutes(60);
        assert.strictEqual(opsCalls(fake).length, 1, "nothing runs far from the new expiry");
        yield* TestClock.setTime(refreshedMs - 12 * 60_000);
        yield* minutesUntil(5, () => opsCalls(fake).length === 2);
        assert.isAtLeast(opsCalls(fake)[1]?.atMs ?? 0, refreshedMs - 10 * 60_000);
      }),
    ),
  );

  it.effect(
    "#959/AC-5 a network failure leaves renewal silent and calls again on the cadence",
    () =>
      keepsRetryingAfter({
        code: 255,
        stderr: 'Could not connect to the endpoint URL: "https://sts.us-east-2.amazonaws.com/"',
      }),
  );

  it.effect("#959/AC-6 a timed-out call leaves renewal silent and calls again on the cadence", () =>
    keepsRetryingAfter({ code: 0, stderr: "", hang: true }),
  );

  it.effect("#959/AC-7 a missing or v1 CLI is not needs-login and is retried on the cadence", () =>
    Effect.forEach(
      [null, "aws-cli/1.29.0 Python/3.11.6"],
      (version) =>
        withMachine({ version }, (fake, service, logs, _rewrite, setOpsExpiry) =>
          Effect.gen(function* () {
            yield* expireIn(setOpsExpiry, -67 * 60_000);
            yield* minutesUntil(3, () => renewalsEnded(logs) === 1);
            assert.strictEqual((yield* service.view).sessions[1]?.renewal, "silent");
            yield* minutes(13);
            assert.strictEqual(renewalsEnded(logs), 1, "no second attempt inside the interval");
            yield* minutesUntil(5, () => renewalsEnded(logs) === 2);
            assert.strictEqual(fake.probesOf().length, 0, "nothing to call without a v2 CLI");
            assert.strictEqual(fake.loginsOf().length, 0);
          }),
        ),
      { discard: true },
    ),
  );
});

/** A transient failure raises no sign-in card, and the next call comes a full interval later. */
const keepsRetryingAfter = (probe: { code: number; stderr: string; hang?: boolean }) =>
  withMachine({ version: "aws-cli/2.22.1" }, (fake, service, logs, _rewrite, setOpsExpiry) =>
    Effect.gen(function* () {
      fake.probeCodes.set("ops-admin", probe);
      yield* expireIn(setOpsExpiry, -67 * 60_000);
      // A timed-out call ends a clock tick after its spawn, so each wait allows a few ticks.
      yield* minutesUntil(5, () => renewalsEnded(logs) === 1);
      const ops = (yield* service.view).sessions[1];
      assert.deepStrictEqual([ops?.renewal, ops?.login.state], ["silent", "idle"]);
      assert.strictEqual(opsCalls(fake).length, 1, "the view reuses the renewal's fresh result");
      yield* minutes(13);
      assert.strictEqual(opsCalls(fake).length, 1, "no second call inside the interval");
      yield* minutesUntil(6, () => renewalsEnded(logs) === 2);
      assert.strictEqual(opsCalls(fake).length, 2);
      assert.strictEqual(fake.loginsOf().length, 0, "no browser and no device code");
    }),
  );
const isOpsRenewalEnd = (line: string) =>
  line.includes("machine aws renewal ended") && line.includes('"ops"');
const renewalsEnded = (logs: ReadonlyArray<string>) => logs.filter(isOpsRenewalEnd).length;

/** The renewal loop reads real files: each minute of test time gets a few real milliseconds. */
const livePause = TestClock.withLive(Effect.sleep("5 millis"));
const minutes = (count: number) =>
  Effect.forEach(
    Array.from({ length: count }),
    () => TestClock.adjust("1 minute").pipe(Effect.andThen(livePause)),
    { discard: true },
  );
/** Advances the clock a minute at a time, at most `limit` minutes, until `settled` holds. */
const minutesUntil = (limit: number, settled: () => boolean) =>
  Effect.gen(function* () {
    for (let minute = 0; minute < limit && !settled(); minute += 1) yield* minutes(1);
    yield* until(settled, `not settled within ${limit} minutes`);
  });
const until = (settled: () => boolean, failure = "the awaited renewal did not come") =>
  Effect.gen(function* () {
    for (let tick = 0; tick < 400 && !settled(); tick += 1) yield* livePause;
    assert.isTrue(settled(), failure);
  });

const OPS_EXPIRES_MS = Date.parse("2026-01-01T00:00:00Z");
const RETRY_EVERY_MS = 15 * 60_000;
/** Sets the ops token to expire `offsetMs` from now; the test clock only moves forward. */
const expireIn = (setOpsExpiry: (expiresAt: string) => Effect.Effect<void>, offsetMs: number) =>
  Effect.gen(function* () {
    const expiresMs = (yield* Clock.currentTimeMillis) + offsetMs;
    yield* setOpsExpiry(DateTime.formatIso(DateTime.makeUnsafe(expiresMs)));
    return expiresMs;
  });
const opsCalls = (fake: Fake) => fake.probesOf().filter((call) => call.args[3] === "ops-admin");
const OPS_CONFIG = `[sso-session ops]
sso_start_url = https://${PORTAL_HOST}/start
sso_region = us-east-2

[profile ops-admin]
sso_session = ops
sso_account_id = 111111111111
sso_role_name = Admin
`;

const await_ = (result: MachineAwsSessions.StartLoginResult): string =>
  result.kind === "refused" ? result.reason : result.kind;
