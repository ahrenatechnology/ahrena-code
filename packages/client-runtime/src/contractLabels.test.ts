import { describe, expect, it } from "vite-plus/test";

import { providerGuardTier } from "./contractLabels.ts";

describe("providerGuardTier", () => {
  it("#1064/AC-2 says full access is available, or why it is locked, from the snapshot", () => {
    expect(providerGuardTier({})).toBeNull();
    expect(
      providerGuardTier({ protectedTargetGuard: "enforced", fullAccessAllowed: true }),
    ).toEqual({ tone: "available", text: "Full access available · protected targets guarded" });
    expect(
      providerGuardTier({ protectedTargetGuard: "missing", fullAccessAllowed: false }),
    ).toEqual({
      tone: "missing",
      text: "Full access locked: the protection did not load on this machine.",
    });
    expect(
      providerGuardTier({ protectedTargetGuard: "unsupported", fullAccessAllowed: false }),
    ).toEqual({
      tone: "unsupported",
      text: "Full access locked: this provider does not protect protected targets yet.",
    });
  });
});
