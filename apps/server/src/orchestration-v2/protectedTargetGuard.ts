import type { ProtectedTargetGuardStatus, ProviderDriverKind } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

/** `runtime`: the session reports its own guard. The other drivers refuse no protected target yet. */
export const PROTECTED_TARGET_GUARD_BY_DRIVER: Readonly<Record<string, "runtime" | "unsupported">> =
  {
    claudeAgent: "runtime",
    codex: "runtime",
    cursor: "unsupported",
    grok: "unsupported",
    opencode: "unsupported",
    antigravity: "unsupported",
    kiro: "unsupported",
    pi: "unsupported",
    muse: "unsupported",
    fx: "unsupported",
    acpRegistry: "unsupported",
  };

/** A guarded driver whose session reports no guard reads `missing`, never `enforced`. */
export function protectedTargetGuardStatus(runtime: {
  readonly driver: ProviderDriverKind;
  readonly protectedTargetGuard?: ProviderAdapter.ProviderAdapterSessionRuntime["protectedTargetGuard"];
}): ProtectedTargetGuardStatus {
  return PROTECTED_TARGET_GUARD_BY_DRIVER[runtime.driver] === "runtime"
    ? (runtime.protectedTargetGuard ?? "missing")
    : "unsupported";
}
