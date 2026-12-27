import { describe, expect, it, vi } from "vite-plus/test";

import { makeGuardDeadline } from "./guardDeadline.ts";

describe("makeGuardDeadline", () => {
  it("#845/AC-1 gives a verdict reached in time and leaves no timer behind", async () => {
    vi.useFakeTimers();
    try {
      const withDeadline = makeGuardDeadline(1_000);
      await expect(
        withDeadline(
          async () => "verdict",
          undefined,
          () => "expired",
        ),
      ).resolves.toBe("verdict");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
