import { assert, describe, it } from "@effect/vitest";

import { namedFieldsOf, profileEnvironment, reasonOfException } from "./SsmSdk.ts";

const named = (name: string, extra: object = {}): Error =>
  Object.assign(new Error("arn:aws:iam::123456789012:role/Secret token=abc"), { name, ...extra });

describe("SsmSdk", () => {
  it("#518/AC-5 reads a missing CLI session as an expired one, whatever the SDK says", () => {
    assert.strictEqual(reasonOfException(named("TokenProviderError")), "expired");
    assert.strictEqual(reasonOfException(named("CredentialsProviderError")), "expired");
    assert.strictEqual(reasonOfException(named("AccessDeniedException")), "denied");
    assert.strictEqual(reasonOfException("not an error"), "failed");
  });

  it("keeps only the named fields of an exception, never its message", () => {
    const fields = namedFieldsOf(
      named("TargetNotConnected", { $metadata: { requestId: "r-1", httpStatusCode: 400 } }),
    );
    assert.deepStrictEqual(fields, {
      exceptionName: "TargetNotConnected",
      requestId: "r-1",
      httpStatusCode: 400,
    });
    assert.notInclude(JSON.stringify(fields), "abc");
  });

  it("#518/AC-5 gives a child process the profile and the region of the call, never a key", () => {
    assert.deepStrictEqual(profileEnvironment("barte-admin", "us-east-1"), {
      AWS_PROFILE: "barte-admin",
      AWS_REGION: "us-east-1",
      AWS_DEFAULT_REGION: "us-east-1",
    });
  });
});
