import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as TestClock from "effect/testing/TestClock";
import type { ClaudeCapabilitiesProbe } from "../ClaudeProvider.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeClaudeRecoveryEligibilityVerifier } from "./ClaudeDriver.ts";

const instanceId = ProviderInstanceId.make("claude-recovery-fixture");
const selection = { instanceId, model: "claude-sonnet-4-6" };
const capabilities: ClaudeCapabilitiesProbe = {
  email: "fixture@example.invalid",
  organization: "synthetic-personal-organization",
  subscriptionType: "max",
  tokenSource: "oauth",
  apiKeySource: "none",
  apiProvider: "firstParty",
  slashCommands: [],
  usage: {
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: {
      extra_usage: {
        is_enabled: false,
        monthly_limit: null,
        used_credits: null,
        utilization: null,
      },
    },
  },
  recoverySettings: {},
};

it.effect(
  "uses fresh Claude metadata and never reuses a successful billing preflight after failure",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      let fail = false;
      const verify = makeClaudeRecoveryEligibilityVerifier({
        instanceId,
        enabled: true,
        usageAccess: Effect.succeed(true),
        environment: {},
        probe: (cwd) =>
          Effect.suspend(() => {
            calls.push(cwd);
            return fail
              ? Effect.fail(
                  new ProviderDriverError({
                    driver: ProviderDriverKind.make("claudeAgent"),
                    instanceId,
                    detail: "probe unavailable",
                  }),
                )
              : Effect.succeed(capabilities);
          }),
      });
      const first = yield* verify({ selection, cwd: "/fixture/project-a" });
      assert.equal(first.status, "confirmed");
      fail = true;
      const second = yield* verify({ selection, cwd: "/fixture/project-b" });
      assert.equal(second.status, "unavailable");
      assert.deepEqual(calls, ["/fixture/project-a", "/fixture/project-b"]);
    }),
);

it.effect.each(["access_denied", "disabled", "different_instance"] as const)(
  "does not probe Claude recovery when %s",
  (scenario) =>
    Effect.gen(function* () {
      let calls = 0;
      const verify = makeClaudeRecoveryEligibilityVerifier({
        instanceId,
        enabled: scenario !== "disabled",
        usageAccess: Effect.succeed(scenario !== "access_denied"),
        environment: {},
        probe: () =>
          Effect.sync(() => {
            calls++;
            return capabilities;
          }),
      });
      const evidence = yield* verify({
        selection:
          scenario === "different_instance"
            ? { ...selection, instanceId: ProviderInstanceId.make("other-project-account") }
            : selection,
        cwd: "/fixture/project",
      });
      assert.notEqual(evidence.status, "confirmed");
      assert.equal(calls, 0);
    }),
);

it.effect("does not renew a Claude evidence deadline after a slow metadata probe", () =>
  Effect.gen(function* () {
    const started = DateTime.toEpochMillis(yield* DateTime.now);
    const verify = makeClaudeRecoveryEligibilityVerifier({
      instanceId,
      enabled: true,
      usageAccess: Effect.succeed(true),
      environment: {},
      probe: () => TestClock.adjust("6 seconds").pipe(Effect.as(capabilities)),
    });
    const evidence = yield* verify({ selection, cwd: "/fixture/project" });
    assert.equal(evidence.status, "confirmed");
    if (evidence.status !== "confirmed") return;
    assert.equal(evidence.expiresAtMs, started + 5_000);
    assert.isBelow(evidence.expiresAtMs, DateTime.toEpochMillis(yield* DateTime.now));
  }),
);
