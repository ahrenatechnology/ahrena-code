import { assert, describe, it } from "@effect/vitest";

import { bothAttemptsFailed, isRetryableTurnFailure } from "./DelegationBirthRetry.ts";

const failure = { message: "boom", code: null, retryable: null };

describe("delegation birth retry rules", () => {
  it.each(["provider_error", "transport_error", "unknown"] as const)(
    "#607/AC-3 a %s failure gets another turn",
    (failureClass) => {
      assert.isTrue(isRetryableTurnFailure({ ...failure, class: failureClass }));
    },
  );

  it.each(["usage_limit", "permission_error", "validation_error"] as const)(
    "#607/AC-5 a %s failure is not repeated",
    (failureClass) => {
      assert.isFalse(isRetryableTurnFailure({ ...failure, class: failureClass }));
    },
  );

  it("#607/AC-5 a failure the provider marks final is not repeated", () => {
    assert.isFalse(
      isRetryableTurnFailure({ ...failure, class: "provider_error", retryable: false }),
    );
  });

  it("#607/AC-4 one message names both causes", () => {
    const message = bothAttemptsFailed("first cause", "second cause");
    assert.include(message, "Attempt 1: first cause");
    assert.include(message, "Attempt 2: second cause");
  });
});
