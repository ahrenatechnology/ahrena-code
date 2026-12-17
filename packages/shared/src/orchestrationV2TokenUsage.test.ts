import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mergeProviderTurnTokenUsage } from "./orchestrationV2TokenUsage.ts";

const earlier = {
  usedTokens: 100,
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies OrchestrationV2ProviderTurnTokenUsage;
const later = {
  usedTokens: 200,
  updatedAt: "2026-01-01T00:00:01.000Z",
} satisfies OrchestrationV2ProviderTurnTokenUsage;
const sameInstant = {
  usedTokens: 300,
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies OrchestrationV2ProviderTurnTokenUsage;

describe("mergeProviderTurnTokenUsage", () => {
  it("returns the current report when there is no next report", () => {
    expect(mergeProviderTurnTokenUsage(earlier, undefined)).toBe(earlier);
  });

  it("returns the next report when there is no current report", () => {
    expect(mergeProviderTurnTokenUsage(undefined, later)).toBe(later);
  });

  it("keeps the current report when the next one is stamped earlier", () => {
    expect(mergeProviderTurnTokenUsage(later, earlier)).toBe(later);
  });

  it("takes the next report when it is stamped later", () => {
    expect(mergeProviderTurnTokenUsage(earlier, later)).toBe(later);
  });

  it("takes the next report when it is stamped at the same instant", () => {
    expect(mergeProviderTurnTokenUsage(earlier, sameInstant)).toBe(sameInstant);
  });
});
