import { NodeId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import { autoExportText, autoInstructions } from "./autoInstructions.ts";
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
    const instructions = autoInstructions("/root", "person-facing");
    expect(instructions).toContain("Available agents:");
    for (const name of AUTO_HIDDEN_AGENT_NAMES) {
      expect(first).not.toMatch(new RegExp(`:${name}\\b`));
      expect(instructions).not.toMatch(new RegExp(`:${name}\\b`));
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

  it.each([
    "The plan is ready. Do you approve it?",
    "Plano pronto. Aguardando sua aprovação.",
    "Plano pronto para revisão. **Aprova?**",
    "Checks are green. Ready to merge.",
  ])("keeps a finished task that awaits approval ahead of newer finished ones: %s", (result) => {
    const awaiting = task("t-awaiting", "completed", result);
    const newer = ["t1", "t2", "t3", "t4"].map((id) => task(id, "completed", "Done."));
    const prompt = autoCoordinationPrompt({ text: "ok", attachments: [] }, [awaiting, ...newer]);
    expect(prompt).toContain('"taskId":"t-awaiting"');
    expect(prompt).not.toContain('"taskId":"t1"');
  });

  it("gives Auto the same agent cards as the router, with the source path", () => {
    const instructions = autoInstructions("/root", "person-facing");
    expect(instructions).toContain("Not for: messages to people (Slack, email)");
    expect(instructions).toMatch(/Source: \S+/);
  });

  it("tells the router and Auto how a split request is delegated", () => {
    const prompt = autoCoordinationPrompt({ text: "a and b", attachments: [] }, []);
    const marker = "Separate tasks still to delegate:";
    expect(prompt).toContain(marker);
    expect(autoInstructions("/root", "person-facing")).toContain(marker);
  });
});

function prefixLength(prompt: string) {
  return prompt.indexOf("## This request");
}
