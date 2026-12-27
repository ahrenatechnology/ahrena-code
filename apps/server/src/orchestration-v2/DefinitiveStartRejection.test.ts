import { assert, it } from "@effect/vitest";
import { CommandId, TextGenerationError } from "@t3tools/contracts";

import {
  boundedRejectionReason,
  definitiveStartRejectionReason,
} from "./DefinitiveStartRejection.ts";
import {
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorDispatchError,
} from "./Orchestrator.ts";

const commandId = CommandId.make("auto-route:run:1");

it("#481/AC-2 bounds a rejection reason and removes credentials", () => {
  assert.equal(
    boundedRejectionReason("failed with Bearer abcdef123456 and password=hunter2 at\n  step"),
    "failed with Bearer <redacted> and password=<redacted> at step",
  );
  const bounded = boundedRejectionReason("x".repeat(1000));
  assert.isAtMost(bounded.length, 240);
  assert.isTrue(bounded.endsWith("…"));
});

it("#481/AC-2 redacts prefixed keys, quoted JSON keys and bare JWTs", () => {
  assert.equal(boundedRejectionReason("access_token=abc123def456"), "access_token=<redacted>");
  assert.equal(boundedRejectionReason("accessToken: abc123def456"), "accessToken: <redacted>");
  assert.equal(boundedRejectionReason('{"password":"hunter2"}'), '{"password":"<redacted>"}');
  assert.equal(boundedRejectionReason('{"api_key": "abcd1234efgh"}'), '{"api_key": "<redacted>"}');
  assert.equal(
    boundedRejectionReason("rejected eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl today"),
    "rejected <redacted> today",
  );
});

it("#481/AC-2 a very long reason is redacted promptly", () => {
  // The test timeout is the bound: a quadratic pattern runs for seconds on this input.
  assert.equal(boundedRejectionReason("a".repeat(100_000)).length, 240);
  assert.isAtMost(boundedRejectionReason("token".repeat(20_000)).length, 240);
});

it("#481/AC-1 a replayed rejection and a validation rejection are definitive", () => {
  assert.equal(
    definitiveStartRejectionReason(
      new OrchestratorCommandPreviouslyRejectedError({
        commandId,
        commandType: "auto.request.resolve",
        detail: "No longer eligible.",
      }),
    ),
    "No longer eligible.",
  );
  assert.equal(
    definitiveStartRejectionReason(
      new OrchestratorDispatchError({
        commandId,
        commandType: "auto.request.resolve",
        cause: "No longer eligible.",
      }),
    ),
    "No longer eligible.",
  );
});

it("#481/AC-3 an infrastructure failure or an unknown error is not definitive", () => {
  assert.isUndefined(
    definitiveStartRejectionReason(
      new OrchestratorDispatchError({
        commandId,
        commandType: "auto.request.resolve",
        cause: new Error("database is locked"),
      }),
    ),
  );
  assert.isUndefined(definitiveStartRejectionReason(new Error("provider unavailable")));
});

it("#857/AC-2 Auto routing a provider cannot do is definitive; a failed generation is not", () => {
  assert.equal(
    definitiveStartRejectionReason(
      new TextGenerationError({
        operation: "generateAutoCoordination",
        detail: "provider-internal detail",
        unsupported: true,
      }),
    ),
    "This provider cannot route in Auto; choose another model.",
  );
  assert.isUndefined(
    definitiveStartRejectionReason(
      new TextGenerationError({ operation: "generateAutoCoordination", detail: "timed out" }),
    ),
  );
  assert.isUndefined(
    definitiveStartRejectionReason(
      new TextGenerationError({
        operation: "generateWorkflowDraft",
        detail: "cannot draft",
        unsupported: true,
      }),
    ),
  );
});
