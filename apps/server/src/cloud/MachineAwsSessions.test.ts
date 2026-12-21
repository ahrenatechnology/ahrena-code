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
        assert.deepStrictEqual(ops?.profiles, [{ name: "ops-admin", region: "us-east-2" }]);
        assert.notMatch(
          JSON.stringify(view),
          /SECRET|start"|111111111111|Admin"|accountId|roleName|"deviceCode"/,
        );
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
});

const await_ = (result: MachineAwsSessions.StartLoginResult): string =>
  result.kind === "refused" ? result.reason : result.kind;
