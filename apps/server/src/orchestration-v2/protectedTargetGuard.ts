import type {
  ProtectedTargetGuardStatus,
  ProviderDriverKind,
  RuntimeMode,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";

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

// Why a full-access turn will not start on a provider that cannot refuse a write to a protected target.
export const PROTECTED_TARGET_GUARD_UNENFORCED =
  "This provider cannot refuse writes to protected targets, so the full-access turn was not started. Run it approval-required, or use a provider whose guard is enforced.";

/**
 * Whether a turn in `runtimeMode` must not start. A guarded driver that has not loaded its guard
 * yet reads `undefined`; its adapter refuses the turn itself once its setup reports `missing`.
 */
export function refusesFullAccess(
  runtime: Parameters<typeof protectedTargetGuardStatus>[0],
  runtimeMode: RuntimeMode,
): boolean {
  if (runtimeMode !== "full-access") return false;
  if (PROTECTED_TARGET_GUARD_BY_DRIVER[runtime.driver] !== "runtime") return true;
  return runtime.protectedTargetGuard === "missing";
}

/** Decides whether a full-access turn or child is refused; a test seam, the real gate by default. */
export const FullAccessRefusal = Context.Reference<typeof refusesFullAccess>(
  "ahrena-code/orchestration-v2/ProviderSessionManager/FullAccessRefusal",
  { defaultValue: () => refusesFullAccess },
);

/**
 * The guard fields of a provider snapshot. A guarded driver no session has reported on yet carries
 * no status and allows full access, as its turn gate does.
 */
export function withProtectedTargetGuard<P extends { readonly driver: ProviderDriverKind }>(
  provider: P,
  live?: ProtectedTargetGuardStatus,
): P & {
  readonly protectedTargetGuard?: ProtectedTargetGuardStatus;
  readonly fullAccessAllowed: boolean;
} {
  const guarded = PROTECTED_TARGET_GUARD_BY_DRIVER[provider.driver] === "runtime";
  const status = guarded ? (live === "unsupported" ? undefined : live) : "unsupported";
  return {
    ...provider,
    ...(status === undefined ? {} : { protectedTargetGuard: status }),
    fullAccessAllowed: !refusesFullAccess(
      {
        driver: provider.driver,
        protectedTargetGuard: status === "unsupported" ? undefined : status,
      },
      "full-access",
    ),
  };
}
