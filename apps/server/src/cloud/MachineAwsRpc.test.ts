import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  mcpClientScopes,
  MachineAwsConnector,
  MachineAwsSignInAllStarted,
  MachineAwsSignInEnded,
  MachineAwsSignInStarted,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";

import {
  CODE_URI,
  LOGIN_OUTPUT,
  SPAWN_FAILURE_TEXT,
  withMachine,
} from "../../testkit/MachineAwsHarness.ts";
import * as MachineAwsRpc from "./MachineAwsRpc.ts";

const encodeStarted = Schema.encodeUnknownEffect(MachineAwsSignInStarted);
const encodeAll = Schema.encodeUnknownEffect(MachineAwsSignInAllStarted);
const encodeEnded = Schema.encodeUnknownEffect(MachineAwsSignInEnded);
const encodeConnector = Schema.encodeUnknownEffect(MachineAwsConnector);
const decodeConnector = Schema.decodeUnknownEffect(MachineAwsConnector);

it.layer(NodeServices.layer)("MachineAwsRpc", (it) => {
  it.effect("#931/AC-3 sign-in-to-all answers renewed when the silent renewal worked", () =>
    withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (fake, service) =>
      Effect.gen(function* () {
        const rpc = MachineAwsRpc.make(service);
        fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
        const renewed = yield* encodeAll(yield* rpc.signInAll({ session: "ops" }));
        assert.strictEqual(renewed.status, "renewed");
        assert.strictEqual(renewed.login.deviceCode, null);
        assert.strictEqual(fake.loginsOf().length, 0);

        fake.probeCodes.set("ops-admin", { code: 255, stderr: "Token has expired" });
        const started = yield* encodeAll(yield* rpc.signInAll({ session: "ops" }));
        assert.strictEqual(started.status, "started");
        assert.strictEqual(started.login.deviceCode?.userCode, "ABCD-EFGH");
        const refused = yield* Effect.flip(rpc.signInAll({ session: "nope" }));
        assert.strictEqual(refused.reason, "unknown");
      }),
    ),
  );

  it.effect(
    "#549/AC-2 the sign-in RPC answers with only the link, code and expiry, then the wait ends it",
    () =>
      withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (fake, service, logs) =>
        Effect.gen(function* () {
          const rpc = MachineAwsRpc.make(service);
          const startedMs = yield* Clock.currentTimeMillis;
          const started = yield* rpc.signInStart({ session: "ops" });
          const onWire = yield* encodeStarted(started);
          assert.strictEqual(onWire.status, "started");
          assert.deepStrictEqual(onWire.login.deviceCode, {
            verificationUri: CODE_URI,
            userCode: "ABCD-EFGH",
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedMs + 300_000)),
          });
          assert.strictEqual(onWire.login.state, "running");

          const again = yield* rpc.signInStart({ session: "ops" });
          assert.strictEqual(again.status, "already-running");
          assert.strictEqual(fake.loginsOf().length, 1);

          const waiting = yield* Effect.forkChild(rpc.signInWait({ session: "ops" }));
          fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
          yield* Deferred.succeed(fake.loginExit, 0);
          const ended = yield* encodeEnded(yield* Fiber.join(waiting));
          assert.strictEqual(ended.login.state, "succeeded");
          assert.strictEqual(ended.login.exitCode, 0);
          assert.strictEqual(ended.login.deviceCode, null);
          assert.notMatch(logs.join("\n"), /ABCD-EFGH|111111111111|SECRET|device\?user_code/);
        }),
      ),
  );

  it.effect("#549/AC-2 the cancel RPC ends a running sign-in and says when none runs", () =>
    withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (_fake, service) =>
      Effect.gen(function* () {
        const rpc = MachineAwsRpc.make(service);
        yield* rpc.signInStart({ session: "ops" });
        const canceled = yield* rpc.signInCancel({ session: "ops" });
        assert.strictEqual(canceled.login.state, "canceled");
        assert.strictEqual(canceled.login.deviceCode, null);
        assert.strictEqual(
          (yield* Effect.flip(rpc.signInCancel({ session: "ops" }))).reason,
          "not-running",
        );
        assert.strictEqual(
          (yield* Effect.flip(rpc.signInCancel({ session: "nope" }))).reason,
          "unknown",
        );
      }),
    ),
  );

  it.effect("#549/AC-2 the wait RPC refuses a session the machine does not have", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (_fake, service) =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          MachineAwsRpc.make(service).signInWait({ session: "x" }),
        );
        assert.strictEqual(refused.reason, "unknown");
      }),
    ),
  );

  it.effect("#549/AC-2 a refused sign-in is a reason code, with none of why", () =>
    withMachine({ version: null }, (_fake, service, logs) =>
      Effect.gen(function* () {
        const rpc = MachineAwsRpc.make(service);
        const refused = yield* Effect.flip(rpc.signInStart({ session: "ops" }));
        assert.strictEqual(refused._tag, "MachineAwsSignInError");
        assert.strictEqual(refused.reason, "cli-missing");
        assert.notMatch(JSON.stringify(refused) + logs.join(""), /SPAWN-FAILURE-TEXT|secret\/path/);
        assert.notInclude(String(refused.message), SPAWN_FAILURE_TEXT);
      }),
    ),
  );

  it.effect("#549/AC-4 the sessions answer carries no cache content and fits the contract", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (_fake, service, logs) =>
      Effect.gen(function* () {
        const connector = yield* MachineAwsRpc.make(service).sessions(AuthStandardClientScopes);
        const onWire = JSON.stringify(yield* encodeConnector(connector));
        assert.notMatch(onWire, /SECRET|accessToken|refreshToken|clientSecret|"startUrl"/);
        assert.deepStrictEqual(yield* decodeConnector(JSON.parse(onWire)), connector);
        assert.deepStrictEqual(
          connector.sessions.map((session) => [session.name, session.state]),
          [
            ["dev", "valid"],
            ["ops", "expired"],
          ],
        );
        assert.notMatch(logs.join("\n"), /SECRET|111111111111/);
      }),
    ),
  );

  it.effect("#565/AC-1 the sessions answer carries the profile's account id and role name", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (_fake, service) =>
      Effect.gen(function* () {
        const connector = yield* MachineAwsRpc.make(service).sessions(AuthStandardClientScopes);
        const onWire = JSON.stringify(yield* encodeConnector(connector));
        assert.match(onWire, /"accountId":"111111111111"/);
        assert.match(onWire, /"roleName":"Admin"/);
        assert.notMatch(onWire, /SECRET/);
        assert.deepStrictEqual(connector.sessions[1]?.profiles, [
          { name: "ops-admin", region: "us-east-2", accountId: "111111111111", roleName: "Admin" },
        ]);
      }),
    ),
  );

  it.effect(
    "a read-only client's sessions answer has each profile's name and region, not its account id or role name",
    () =>
      withMachine({ version: "aws-cli/2.22.1" }, (_fake, service) =>
        Effect.gen(function* () {
          const rpc = MachineAwsRpc.make(service);
          for (const scopes of [mcpClientScopes("read-only"), [AuthOrchestrationReadScope]]) {
            const connector = yield* rpc.sessions(scopes);
            const onWire = JSON.stringify(yield* encodeConnector(connector));
            assert.notMatch(onWire, /accountId|roleName|111111111111|Admin/);
            assert.deepStrictEqual(connector.sessions[1]?.profiles, [
              { name: "ops-admin", region: "us-east-2" },
            ]);
            assert.deepStrictEqual(
              connector.sessions.map((session) => [session.name, session.state]),
              [
                ["dev", "valid"],
                ["ops", "expired"],
              ],
            );
          }
        }),
      ),
  );

  it.effect(
    "#565/AC-2 the app's standard client gets each profile's account id and role name",
    () =>
      withMachine({ version: "aws-cli/2.22.1" }, (_fake, service) =>
        Effect.gen(function* () {
          const connector = yield* MachineAwsRpc.make(service).sessions(AuthStandardClientScopes);
          assert.deepStrictEqual(connector.sessions[1]?.profiles, [
            {
              name: "ops-admin",
              region: "us-east-2",
              accountId: "111111111111",
              roleName: "Admin",
            },
          ]);
        }),
      ),
  );

  it.effect("#549/AC-2 the sessions answer never carries the code while a sign-in runs", () =>
    withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (_fake, service) =>
      Effect.gen(function* () {
        const rpc = MachineAwsRpc.make(service);
        const started = yield* rpc.signInStart({ session: "ops" });
        assert.strictEqual(started.login.deviceCode?.userCode, "ABCD-EFGH");

        const connector = yield* rpc.sessions(AuthStandardClientScopes);
        const onWire = JSON.stringify(yield* encodeConnector(connector));
        assert.strictEqual(connector.sessions[1]?.login.state, "running");
        assert.notMatch(onWire, /ABCD-EFGH|device\?user_code|"deviceCode"|verificationUri/);
      }),
    ),
  );

  it.effect("#549/AC-4 a config file that cannot be read is a reason code on the wire", () =>
    withMachine(
      { version: "aws-cli/2.22.1" },
      (_fake, service) =>
        Effect.gen(function* () {
          const connector = yield* MachineAwsRpc.make(service).sessions(AuthStandardClientScopes);
          const onWire = yield* encodeConnector(connector);
          assert.deepStrictEqual(onWire.configFile, {
            status: "error",
            error: { line: 1, reason: "invalid-section-header" },
          });
          assert.notMatch(JSON.stringify(onWire), /message|invalid section header/);
        }),
      "[profile a\nregion = x\n",
    ),
  );
});
