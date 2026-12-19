import { assert, describe, it } from "@effect/vitest";

import {
  MAX_LINE_BYTES,
  decodeRequestLine,
  decodeResponseLine,
  encodeRequestLine,
  encodeResponseLine,
} from "./SsmProxyProtocol.ts";

const request = {
  v: 1,
  sessionId: "work",
  region: "us-east-1",
  targetId: "i-0123456789abcdef0",
  port: 22,
} as const;

const grant = {
  ok: true,
  session: { SessionId: "s-1", TokenValue: "token", StreamUrl: "wss://ssmmessages.example/x" },
  env: { AWS_ACCESS_KEY_ID: "id", AWS_SECRET_ACCESS_KEY: "secret", AWS_REGION: "us-east-1" },
} as const;

describe("#444/AC-7 the proxy protocol", () => {
  it("#444/AC-7 round-trips a request as one line", () => {
    const line = encodeRequestLine(request);
    assert.isFalse(line.slice(0, -1).includes("\n"));
    assert.isTrue(line.endsWith("\n"));
    assert.deepEqual(decodeRequestLine(line), request);
  });

  it("#444/AC-7 rejects a request that is not the schema", () => {
    for (const bad of [
      "not json",
      "[]",
      JSON.stringify({ ...request, v: 2 }),
      JSON.stringify({ ...request, targetId: "i-0; rm -rf" }),
      JSON.stringify({ ...request, port: 0 }),
      JSON.stringify({ ...request, region: "../x" }),
      JSON.stringify({ ...request, extra: "field" }),
    ]) {
      assert.isNull(decodeRequestLine(bad), bad);
    }
  });

  it("#444/AC-7 rejects a line longer than the bound", () => {
    assert.isNull(decodeRequestLine(`${"x".repeat(MAX_LINE_BYTES + 1)}\n`));
  });

  it("#444/AC-7 round-trips a grant and a refusal", () => {
    assert.deepEqual(decodeResponseLine(encodeResponseLine(grant)), grant);
    const refusal = { ok: false, reason: "sign-in-timed-out" } as const;
    assert.deepEqual(decodeResponseLine(encodeResponseLine(refusal)), refusal);
  });

  it("#444/AC-7 accepts only AWS variables in a grant", () => {
    const smuggled = { ...grant, env: { ...grant.env, LD_PRELOAD: "/tmp/x.so" } };
    assert.isNull(decodeResponseLine(JSON.stringify(smuggled)));
    const path = { ...grant, env: { ...grant.env, PATH: "/tmp" } };
    assert.isNull(decodeResponseLine(JSON.stringify(path)));
  });
});
