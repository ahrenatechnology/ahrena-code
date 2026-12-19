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

const barteAdmin = { sessionId: "barte", accountId: "111111111111", roleName: "Admin" };
const barteRead = { sessionId: "barte", accountId: "111111111111", roleName: "ReadOnly" };
const ahrenaAdmin = { sessionId: "ahrena", accountId: "222222222222", roleName: "Admin" };

const provide = Effect.provide(DesktopAwsCredentials.layer);

it.effect("#442/AC-3 refuses to hand out anything before sign-in", () =>
  Effect.gen(function* () {
    const provider = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    const exit = yield* Effect.exit(provider.environment(barteAdmin));
    assert.isTrue(Exit.isFailure(exit));
    assert.include(JSON.stringify(exit), "signed-out");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(provider.command(barteAdmin, "aws", ["sts"]))));
  }).pipe(provide),
);

it.effect("#442/AC-3 hands credentials to a child process only through its environment", () =>
  Effect.gen(function* () {
    const provider = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    yield* provider.set({ ...barteAdmin, region: "eu-west-1", credentials: credentials(60_000) });
    const command = yield* provider.command(barteAdmin, "session-manager-plugin", [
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
    yield* provider.set({ ...barteAdmin, region: "eu-west-1", credentials: credentials(60_000) });
    assert.isTrue(Exit.isSuccess(yield* Effect.exit(provider.environment(barteAdmin))));
    yield* TestClock.adjust("2 minutes");
    const expired = yield* Effect.exit(provider.environment(barteAdmin));
    assert.isTrue(Exit.isFailure(expired));
    assert.include(JSON.stringify(expired), "expired");
    yield* provider.set({
      ...barteAdmin,
      region: "eu-west-1",
      credentials: credentials(10 * 60_000),
    });
    assert.isTrue(Exit.isSuccess(yield* Effect.exit(provider.environment(barteAdmin))));
    yield* provider.clear("barte");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(provider.environment(barteAdmin))));
  }).pipe(provide),
);

it.effect(
  "#442/AC-3 keeps each session and profile apart, and signing out of one leaves the others",
  () =>
    Effect.gen(function* () {
      const provider = yield* DesktopAwsCredentials.DesktopAwsCredentials;
      yield* provider.set({ ...barteAdmin, region: "eu-west-1", credentials: credentials(60_000) });
      yield* provider.set({ ...barteRead, region: "eu-west-1", credentials: credentials(60_000) });
      yield* provider.set({
        ...ahrenaAdmin,
        region: "us-east-1",
        credentials: credentials(60_000),
      });
      const ahrena = yield* provider.environment(ahrenaAdmin);
      assert.equal(ahrena.AWS_REGION, "us-east-1");
      yield* provider.clear("barte");
      assert.isTrue(Exit.isFailure(yield* Effect.exit(provider.environment(barteAdmin))));
      assert.isTrue(Exit.isFailure(yield* Effect.exit(provider.environment(barteRead))));
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(provider.environment(ahrenaAdmin))));
    }).pipe(provide),
);

it.effect(
  "#442/AC-3 refuses a profile that was never activated even when its session is signed in",
  () =>
    Effect.gen(function* () {
      const provider = yield* DesktopAwsCredentials.DesktopAwsCredentials;
      yield* provider.set({ ...barteAdmin, region: "eu-west-1", credentials: credentials(60_000) });
      const exit = yield* Effect.exit(provider.environment(barteRead));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(JSON.stringify(exit), "signed-out");
    }).pipe(provide),
);
