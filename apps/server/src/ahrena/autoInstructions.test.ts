import { describe, expect, it } from "vite-plus/test";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import { autoInstructions } from "./autoInstructions.ts";
import { AUTO_ROUTING_CRITERIA } from "./autoRouting.ts";

describe("Auto instructions", () => {
  it("gives Auto the same agent cards as the router, with the source path", () => {
    const instructions = autoInstructions("/root", "person-facing");
    expect(instructions).toContain("Not for: messages to people (Slack, email)");
    expect(instructions).toMatch(/Source: \S+/);
  });

  it("keeps the routing-correction rule in Auto's prompt and out of the router prompt", () => {
    const router = autoCoordinationPrompt({ text: "a", attachments: [] }, []);
    const instructions = autoInstructions("/root", "person-facing");
    expect(instructions).toMatch(
      /corrects a routing choice[\s\S]*memory tools[\s\S]*before routing/i,
    );
    expect(AUTO_ROUTING_CRITERIA).not.toMatch(/corrects a routing choice|memory/i);
    expect(router).not.toMatch(/corrects a routing choice|memory/i);
  });
});
