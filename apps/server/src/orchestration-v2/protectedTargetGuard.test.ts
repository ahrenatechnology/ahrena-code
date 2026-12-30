import { ProviderDriverKind } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import {
  CLAUDE_PROTECTED_PATH_DENY_RULES,
  claudeProtectedPathHooks,
  claudeProtectedTargetGuard,
} from "./Adapters/claudeProtectedPathGuard.ts";
import { codexProtectedTargetGuard, codexPushGateConfig } from "./Adapters/codexPushGateConfig.ts";
import {
  PROTECTED_TARGET_GUARD_BY_DRIVER,
  protectedTargetGuardStatus,
  withProtectedTargetGuard,
} from "./protectedTargetGuard.ts";

const DRIVERS = [
  "claudeAgent",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "kiro",
  "pi",
  "muse",
  "fx",
  "acpRegistry",
] as const;

const claudeOptions = () => ({
  settings: { permissions: { deny: [...CLAUDE_PROTECTED_PATH_DENY_RULES] } },
  hooks: { PreToolUse: [...claudeProtectedPathHooks({})] },
});

describe("protected-target guard status", () => {
  it("#1061/AC-1 gives every one of the 11 drivers an explicit value", () => {
    assert.deepStrictEqual(
      Object.keys(PROTECTED_TARGET_GUARD_BY_DRIVER).toSorted(),
      [...DRIVERS].toSorted(),
    );
    for (const driver of DRIVERS) {
      const status = protectedTargetGuardStatus({
        driver: ProviderDriverKind.make(driver),
        protectedTargetGuard: "enforced",
      });
      assert.strictEqual(
        status,
        driver === "claudeAgent" || driver === "codex" ? "enforced" : "unsupported",
        driver,
      );
    }
  });

  it("#1061/AC-1 reads missing when a guarded driver reports nothing, unsupported for an unknown one", () => {
    assert.strictEqual(
      protectedTargetGuardStatus({ driver: ProviderDriverKind.make("codex") }),
      "missing",
    );
    assert.strictEqual(
      protectedTargetGuardStatus({ driver: ProviderDriverKind.make("someday") }),
      "unsupported",
    );
  });

  it("#1061/AC-1 Claude is enforced with its hook and deny rules in the session", () => {
    assert.strictEqual(claudeProtectedTargetGuard(claudeOptions()), "enforced");
  });

  it("#1061/AC-2 Claude reads missing when its deny rules are gone", () => {
    const options = claudeOptions();
    assert.strictEqual(
      claudeProtectedTargetGuard({ ...options, settings: { permissions: { deny: [] } } }),
      "missing",
    );
    assert.strictEqual(
      claudeProtectedTargetGuard({
        ...options,
        settings: { permissions: { deny: CLAUDE_PROTECTED_PATH_DENY_RULES.slice(1) } },
      }),
      "missing",
    );
    // A settings file path cannot carry the rules.
    assert.strictEqual(
      claudeProtectedTargetGuard({ ...options, settings: "/settings.json" }),
      "missing",
    );
  });

  it("#1061/AC-2 Claude reads missing when its hook is not installed", () => {
    const options = claudeOptions();
    assert.strictEqual(claudeProtectedTargetGuard({ ...options, hooks: {} }), "missing");
    assert.strictEqual(
      claudeProtectedTargetGuard({ ...options, hooks: { PreToolUse: [{ matcher: "Bash" }] } }),
      "missing",
    );
  });

  it("#1061/AC-1 Codex is enforced only when the thread config loads its guard hook", () => {
    assert.strictEqual(
      codexProtectedTargetGuard(codexPushGateConfig({ AHRENA_PROTECTED_GUARD: "/state/guard" })),
      "enforced",
    );
    // The guard script failed to install, so the gate handed over no guard.
    assert.strictEqual(codexProtectedTargetGuard(codexPushGateConfig({})), "missing");
    assert.strictEqual(
      codexProtectedTargetGuard(
        codexPushGateConfig({ AHRENA_PUSH_GATE_CHECK: "make check", AHRENA_PUSH_GATE_GUARD: "/g" }),
      ),
      "missing",
    );
  });

  it("#1158/AC-1 the provider snapshot carries the guard and whether full access is allowed", () => {
    for (const driver of DRIVERS) {
      const guarded = driver === "claudeAgent" || driver === "codex";
      const provider = { driver: ProviderDriverKind.make(driver) };
      assert.deepStrictEqual(
        withProtectedTargetGuard(provider),
        guarded
          ? { ...provider, fullAccessAllowed: true }
          : { ...provider, protectedTargetGuard: "unsupported", fullAccessAllowed: false },
        driver,
      );
    }
  });

  it("#1158/AC-1 a guarded driver's snapshot follows the live guard it reports", () => {
    const codex = { driver: ProviderDriverKind.make("codex") };
    assert.deepStrictEqual(withProtectedTargetGuard(codex, "enforced"), {
      ...codex,
      protectedTargetGuard: "enforced",
      fullAccessAllowed: true,
    });
    assert.deepStrictEqual(withProtectedTargetGuard(codex, "missing"), {
      ...codex,
      protectedTargetGuard: "missing",
      fullAccessAllowed: false,
    });
  });
});
