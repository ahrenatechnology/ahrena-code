import {
  EnvironmentId,
  FRAMEWORK_REVISION,
  type OrchestratorMcpCapabilitiesResult,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { requireCanonicalRoles, requireRemoteCanonicalRolesFor } from "./canonicalRoles.ts";

type Features = OrchestratorMcpCapabilitiesResult["features"];

const baseFeatures: Features = {
  appOwnedSubagents: true,
  asyncPolling: true,
  cancellation: true,
  batchThreadCreation: true,
  threadManagement: true,
  incrementalThreadRead: true,
  scheduledTasks: true,
  maxBatchThreads: 8,
};

describe("requireCanonicalRoles", () => {
  it.effect("refuses an environment that does not advertise canonical roles", () =>
    Effect.gen(function* () {
      const refused = yield* requireCanonicalRoles(baseFeatures, "workstation").pipe(Effect.flip);

      expect(refused.code).toBe("invalid_request");
      expect(refused.message).toContain("Environment workstation does not support canonical roles");
      expect(refused.message).toContain("Nothing was launched.");
    }),
  );

  it.effect("refuses an environment that accepts only other framework revisions", () =>
    Effect.gen(function* () {
      const refused = yield* requireCanonicalRoles(
        { ...baseFeatures, canonicalRoleRevisions: ["older-framework-revision"] },
        "workstation",
      ).pipe(Effect.flip);

      expect(refused.code).toBe("invalid_request");
      expect(refused.message).toContain(
        `does not accept framework revision ${FRAMEWORK_REVISION.slice(0, 7)}`,
      );
      expect(refused.message).toContain("it accepts older-f");
      expect(refused.message).toContain("Nothing was launched.");
    }),
  );

  it.effect("accepts an environment that advertises this framework revision", () =>
    Effect.gen(function* () {
      yield* requireCanonicalRoles(
        {
          ...baseFeatures,
          canonicalRoleRevisions: ["older-framework-revision", FRAMEWORK_REVISION],
        },
        "workstation",
      );
    }),
  );
});

describe("requireRemoteCanonicalRolesFor", () => {
  it.effect("reads no capabilities when the call names no role", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const forwarding = {
        call: () => Ref.update(calls, (count) => count + 1).pipe(Effect.as({} as never)),
        links: () => Effect.succeed({ links: [] } as never),
      } as never;

      yield* requireRemoteCanonicalRolesFor(
        {},
        forwarding,
        {} as never,
        EnvironmentId.make("environment-remote"),
      );

      expect(yield* Ref.get(calls)).toBe(0);
    }),
  );
});
