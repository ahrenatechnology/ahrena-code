import { describe, expect, it } from "vite-plus/test";
import {
  AUTO_HIDDEN_AGENT_NAMES,
  AUTO_ROUTING_CRITERIA,
  AUTO_START_INLINE,
} from "./autoRouting.ts";

describe("Auto routing criteria", () => {
  it("rejects a misspelled hidden agent name at compile time", () => {
    // @ts-expect-error "hepaestus" is not a framework agent name
    expect(AUTO_HIDDEN_AGENT_NAMES.has("hepaestus")).toBe(false);
  });

  it("#298/AC-1 splits one message into one topic per independent deliverable and owner", () => {
    expect(AUTO_ROUTING_CRITERIA).toMatch(/one task per independent deliverable and owner/i);
    expect(AUTO_ROUTING_CRITERIA).toContain("topics");
    expect(AUTO_ROUTING_CRITERIA).toContain("Never run two parallel tasks on the same files");
    expect(AUTO_ROUTING_CRITERIA).toMatch(/several messages about the same component/i);
  });

  it("#298/AC-4 keeps the start-inline criteria in one shared block", () => {
    expect(AUTO_ROUTING_CRITERIA).toContain(AUTO_START_INLINE);
    expect(AUTO_START_INLINE).toContain("When in doubt, start the work in this chat");
  });
});
