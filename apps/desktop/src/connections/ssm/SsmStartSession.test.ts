import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";

import {
  makeSsmStartSession,
  SsmStartSessionError,
  type SsmSdkStart,
  type SsmSdkStartInput,
} from "./SsmStartSession.ts";

const SECRET = "secret-access-key-of-the-role-9f8e7d";
const TOKEN = "session-token-of-the-ssm-session-1a2b3c";
const environment = {
  AWS_ACCESS_KEY_ID: Redacted.make("AKIAEXAMPLE"),
  AWS_SECRET_ACCESS_KEY: Redacted.make(SECRET),
  AWS_SESSION_TOKEN: Redacted.make("role-session-token"),
  AWS_REGION: "sa-east-1",
};
const input = {
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  request: {
    documentName: "AWS-StartSSHSession",
    parameters: { portNumber: ["22"] },
  },
  environment,
};
const answer = { SessionId: "dev-0abc", TokenValue: TOKEN, StreamUrl: "wss://stream" };

const serviceOf = (send: SsmSdkStart) => makeSsmStartSession(send);
const named = (name: string) => Object.assign(new Error(`boom ${SECRET}`), { name });

describe("#444/AC-6 StartSession through the SDK", () => {
  it.effect("#444/AC-6 asks for the document of the request with the role credentials", () => {
    const seen: SsmSdkStartInput[] = [];
    return Effect.gen(function* () {
      const payload = yield* serviceOf(async (call) => {
        seen.push(call);
        return answer;
      }).start(input);
      assert.equal(payload.sessionId, "dev-0abc");
      assert.equal(payload.streamUrl, "wss://stream");
      assert.equal(Redacted.value(payload.tokenValue), TOKEN);
      assert.equal(seen.length, 1);
      assert.equal(seen[0]?.target, "i-0123456789abcdef0");
      assert.equal(seen[0]?.documentName, "AWS-StartSSHSession");
      assert.deepEqual(seen[0]?.parameters, { portNumber: ["22"] });
      assert.equal(seen[0]?.credentials.secretAccessKey, SECRET);
    });
  });

  it.effect("#444/AC-6 an answer without a session id, token or stream url is a failure", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        serviceOf(async () => ({ SessionId: "dev-0abc" })).start(input),
      );
      assert.isTrue(Exit.isFailure(exit));
    }),
  );

  it.effect.each([
    ["ExpiredTokenException", "expired"],
    ["AccessDeniedException", "denied"],
    ["TargetNotConnected", "target-offline"],
    ["InternalFailure", "failed"],
  ] as const)("#444/AC-4 the SDK exception %s is the reason %s", ([name, reason]) =>
    Effect.gen(function* () {
      const error = yield* serviceOf(async () => {
        throw named(name);
      })
        .start(input)
        .pipe(Effect.flip);
      assert.instanceOf(error, SsmStartSessionError);
      assert.equal(error.reason, reason);
      assert.equal(error.exceptionName, name);
    }),
  );

  it.effect("#444/AC-2 the error keeps the exception name and never its message", () =>
    Effect.gen(function* () {
      const error = yield* serviceOf(async () => {
        throw named("ExpiredTokenException");
      })
        .start(input)
        .pipe(Effect.flip);
      assert.notInclude(JSON.stringify(error), SECRET);
      assert.notInclude(error.message, SECRET);
    }),
  );

  it.effect("#444/AC-5 an environment without credentials is denied before any call", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const error = yield* serviceOf(async () => {
        calls += 1;
        return answer;
      })
        .start({ ...input, environment: { AWS_REGION: "sa-east-1" } })
        .pipe(Effect.flip);
      assert.equal(error.reason, "denied");
      assert.equal(calls, 0);
    });
  });
});
