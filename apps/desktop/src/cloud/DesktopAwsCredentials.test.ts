import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import type { AwsRoleCredentials } from "./AwsSsoApi.ts";
import * as DesktopAwsCredentials from "./DesktopAwsCredentials.ts";

const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const TOKEN = "IQoJb3JpZ2luX2VjEXAMPLE-session-token";
const KEY_ID = "ASIAEXAMPLEKEYID1234";

const credentials = (expiresAtMs: number): AwsRoleCredentials => ({
  accessKeyId: Redacted.make(KEY_ID),
  secretAccessKey: Redacted.make(SECRET),
  sessionToken: Redacted.make(TOKEN),
  expiresAtMs,
});

const provide = Effect.provide(DesktopAwsCredentials.layer);

it.effect("#442/AC-3 refuses to hand out anything before sign-in", () =>
  Effect.gen(function* () {
    const provider = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    const exit = yield* Effect.exit(provider.environment);
    assert.isTrue(Exit.isFailure(exit));
    assert.include(JSON.stringify(exit), "signed-out");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(provider.command("aws", ["sts"]))));
  }).pipe(provide),
);

it.effect("#442/AC-3 hands credentials to a child process only through its environment", () =>
  Effect.gen(function* () {
    const provider = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    yield* provider.set({ region: "eu-west-1", credentials: credentials(60_000) });
    const command = yield* provider.command("session-manager-plugin", [
      "--target",
      "i-0abc",
      "--region",
      "eu-west-1",
    ]);
    assert.equal(command._tag, "StandardCommand");
    if (command._tag !== "StandardCommand") return;
    assert.deepEqual(command.args.map(String), ["--target", "i-0abc", "--region", "eu-west-1"]);
    assert.isTrue(command.options.extendEnv);
    const env = command.options.env ?? {};
    assert.equal(Redacted.value(env.AWS_ACCESS_KEY_ID as Redacted.Redacted<string>), KEY_ID);
    assert.equal(Redacted.value(env.AWS_SECRET_ACCESS_KEY as Redacted.Redacted<string>), SECRET);
    assert.equal(Redacted.value(env.AWS_SESSION_TOKEN as Redacted.Redacted<string>), TOKEN);
    assert.equal(env.AWS_REGION, "eu-west-1");
    for (const secret of [SECRET, TOKEN, KEY_ID]) {
      assert.notInclude(command.args.map(String).join(" "), secret);
      assert.notInclude(String(command.command), secret);
      assert.notInclude(JSON.stringify(command.args), secret);
      assert.notInclude(String(env.AWS_SECRET_ACCESS_KEY), secret);
    }
  }).pipe(provide),
);

it.effect("#442/AC-3 stops handing credentials out once they expire or are cleared", () =>
  Effect.gen(function* () {
    const provider = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    yield* provider.set({ region: "eu-west-1", credentials: credentials(60_000) });
    assert.isTrue(Exit.isSuccess(yield* Effect.exit(provider.environment)));
    yield* TestClock.adjust("2 minutes");
    const expired = yield* Effect.exit(provider.environment);
    assert.isTrue(Exit.isFailure(expired));
    assert.include(JSON.stringify(expired), "expired");
    yield* provider.set({ region: "eu-west-1", credentials: credentials(10 * 60_000) });
    assert.isTrue(Exit.isSuccess(yield* Effect.exit(provider.environment)));
    yield* provider.clear;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(provider.environment)));
  }).pipe(provide),
);
