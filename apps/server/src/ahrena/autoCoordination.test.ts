import { NodeId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import { autoExportText } from "./autoInstructions.ts";
import { AUTO_HIDDEN_AGENT_NAMES, AUTO_ROUTING_CRITERIA } from "./autoRouting.ts";

const task = (id: string, status: "running" | "completed", result: string | null) => ({
  id: NodeId.make(id),
  status,
  title: id,
  prompt: "Do the work.",
  result,
});

describe("Auto routing prompts", () => {
  it("share one criteria block, hide build-layer executors and keep a cacheable prefix", () => {
    const message = { attachments: [] };
    const first = autoCoordinationPrompt({ ...message, text: "first request" }, []);
    const second = autoCoordinationPrompt({ ...message, text: "second request" }, [
      task("t1", "running", null),
    ]);
    const prefix = first.slice(0, first.indexOf("## This request"));
    expect(second.startsWith(prefix)).toBe(true);
    expect(prefix).toContain(AUTO_ROUTING_CRITERIA);
    expect(autoExportText("person-facing")).toContain(AUTO_ROUTING_CRITERIA);
    for (const name of AUTO_HIDDEN_AGENT_NAMES) {
      expect(first).not.toMatch(new RegExp(`:${name}\\b`));
      expect(autoExportText("person-facing")).not.toMatch(new RegExp(`:${name}\\b`));
    }
  });

  it("keeps the end of a long result so the router sees what a task awaits", () => {
    const result = `${"x".repeat(5000)} Do you approve the plan?`;
    const prompt = autoCoordinationPrompt({ text: "ok", attachments: [] }, [
      task("t1", "completed", result),
    ]);
    expect(prompt).toContain("Do you approve the plan?");
    expect(prompt.length).toBeLessThan(prefixLength(prompt) + 2500);
  });
});

function prefixLength(prompt: string) {
  return prompt.indexOf("## This request");
}
