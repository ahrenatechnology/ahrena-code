import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { decodeHelperResponse, encodeHelperRequest } from "./VpnHelperProtocol.ts";

describe("encodeHelperRequest", () => {
  it("writes a start with the profile text and nothing else", () => {
    const line = encodeHelperRequest({
      type: "start",
      profile: Redacted.make("client\nremote a 1"),
    });
    assert.deepStrictEqual(JSON.parse(line), { type: "start", profile: "client\nremote a 1" });
  });

  it("writes stop and status as the bare type", () => {
    assert.strictEqual(encodeHelperRequest({ type: "stop" }), '{"type":"stop"}');
    assert.strictEqual(encodeHelperRequest({ type: "status" }), '{"type":"status"}');
  });

  it("writes only the answered fields, under the helper's own key names", () => {
    const line = encodeHelperRequest({
      type: "answer",
      prompt: "dynamic_challenge",
      username: null,
      password: null,
      challengeResponse: Redacted.make("123456"),
    });
    assert.deepStrictEqual(JSON.parse(line), {
      type: "answer",
      prompt: "dynamic_challenge",
      challenge_response: "123456",
    });
  });

  it("produces one line, so the client can read it as one NDJSON record", () => {
    const line = encodeHelperRequest({ type: "start", profile: Redacted.make("a\nb\nc") });
    assert.isFalse(line.includes("\n"));
  });
});

describe("decodeHelperResponse", () => {
  it.effect("keeps the version a helper names in its status", () =>
    Effect.gen(function* () {
      const report = yield* decodeHelperResponse(
        '{"type":"status","state":"idle","prompt":null,"failure":null,"failure_detail":null,"federated":false,"version":"0.14.0"}',
      );
      assert.strictEqual(report.type === "status" ? report.version : null, "0.14.0");
    }),
  );

  it.effect("decodes the status of an older helper that names no version", () =>
    Effect.gen(function* () {
      const report = yield* decodeHelperResponse(
        '{"type":"status","state":"idle","prompt":null,"failure":null,"failure_detail":null,"federated":false}',
      );
      assert.strictEqual(report.type === "status" ? report.version : null, undefined);
    }),
  );

  it.effect("decodes a status report, keeping a failure code a newer helper may add", () =>
    Effect.gen(function* () {
      const report = yield* decodeHelperResponse(
        '{"type":"status","state":"failed","prompt":null,"failure":"a_new_code","failure_detail":null,"federated":false}',
      );
      assert.strictEqual(report.type, "status");
      if (report.type === "status") assert.strictEqual(report.failure, "a_new_code");
    }),
  );

  it.effect(
    "keeps a challenge of 10k characters whole, because a sign-in URL must never be cut",
    () =>
      Effect.gen(function* () {
        const long = "x".repeat(10_000);
        const report = yield* decodeHelperResponse(
          JSON.stringify({
            type: "status",
            state: "awaiting_input",
            prompt: { kind: "auth", challenge: long, echo: false },
            failure: null,
            failure_detail: null,
            federated: false,
          }),
        );
        assert.strictEqual(report.type, "status");
        if (report.type === "status") {
          assert.strictEqual(report.prompt?.challenge, long);
        }
      }),
  );

  it.effect("decodes an error with its code", () =>
    Effect.gen(function* () {
      const response = yield* decodeHelperResponse('{"type":"error","code":"busy","message":"x"}');
      assert.strictEqual(response.type, "error");
    }),
  );

  it.effect("refuses a line that is not a response", () =>
    Effect.gen(function* () {
      const outcome = yield* Effect.exit(decodeHelperResponse('{"type":"nope"}'));
      assert.strictEqual(outcome._tag, "Failure");
    }),
  );
});
