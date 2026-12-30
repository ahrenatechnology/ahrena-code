import { expect, it } from "vite-plus/test";

import { withProviderGuardLock } from "./modelOptions.ts";

const choices = [
  { mode: "approval-required", label: "Supervised" },
  { mode: "full-access", label: "Full access" },
] as const;

it("#1064/AC-1 locks Full access with the shared reason when the provider's guard is not in force", () => {
  const locked = withProviderGuardLock(choices, {
    fullAccessAllowed: false,
    protectedTargetGuard: "unsupported",
  });
  expect(locked.map((choice) => choice.disabledReason)).toEqual([
    undefined,
    "Full access locked: this provider does not protect protected targets yet.",
  ]);
  expect(
    withProviderGuardLock(choices, {
      fullAccessAllowed: true,
      protectedTargetGuard: "enforced",
    }).map((choice) => choice.disabledReason),
  ).toEqual([undefined, undefined]);
});
