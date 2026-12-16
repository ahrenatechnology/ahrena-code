import { describe, expect, it } from "vite-plus/test";
import { AUTO_HIDDEN_AGENT_NAMES } from "./autoRouting.ts";

describe("Auto routing criteria", () => {
  it("rejects a misspelled hidden agent name at compile time", () => {
    // @ts-expect-error "hepaestus" is not a framework agent name
    expect(AUTO_HIDDEN_AGENT_NAMES.has("hepaestus")).toBe(false);
  });
});
