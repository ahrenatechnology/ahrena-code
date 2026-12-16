import { NodeId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { acceptedDelegationContext, autoCoordinationPrompt } from "./autoCoordination.ts";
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

  it("rejects a misspelled hidden agent name at compile time", () => {
    // @ts-expect-error "hepaestus" is not a framework agent name
    expect(AUTO_HIDDEN_AGENT_NAMES.has("hepaestus")).toBe(false);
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

  it("#297/AC-4 asks neither the router nor Auto to split one message across tasks", () => {
    const prompts = [
      autoCoordinationPrompt({ text: "a and b", attachments: [] }, []),
      autoInstructions("/root", "person-facing"),
    ];
    for (const prompt of prompts) {
      expect(prompt).not.toContain("Separate tasks still to delegate");
      expect(prompt).not.toMatch(/one task per topic/i);
      expect(prompt).not.toMatch(/delegate the first topic/i);
      expect(prompt).not.toMatch(/delegate each listed topic/i);
    }
    expect(AUTO_ROUTING_CRITERIA).toContain("Never run two parallel tasks on the same files");
  });

  it("#297/AC-4 does not ask the delegating turn to delegate separate topics", () => {
    const context = acceptedDelegationContext("framework:apollo");
    expect(context).toContain("framework:apollo");
    expect(context).toContain("Do not delegate this request again.");
    expect(context).not.toMatch(/separate topics|one task each/i);
  });

  it("#297/AC-3 states the executor-brief rule in both prompts and lists no executor", () => {
    const rule = "an executor only receives work when its execution brief exists";
    const router = autoCoordinationPrompt({ text: "a", attachments: [] }, []);
    const instructions = autoInstructions("/root", "person-facing");
    expect(router).toContain(rule);
    expect(instructions).toContain(rule);
    expect(instructions).toContain("otherwise the work goes to a coordinator");
    const scope = "a listed executor such as Helios takes work directly when its card fits";
    expect(router).toContain(scope);
    expect(instructions).toContain(scope);
    expect(router).not.toContain("coordinator: an executor");
    const listed = (prompt: string) =>
      prompt.slice(prompt.search(/Available agents:|## Specialists/));
    for (const name of AUTO_HIDDEN_AGENT_NAMES) {
      expect(listed(router)).not.toMatch(new RegExp(`\\(${name},`));
      expect(listed(instructions)).not.toMatch(new RegExp(`\\(${name},`));
    }
  });

  it("#297/AC-3 sends a client database query to Chronos and leaves no card saying Auto answers it", () => {
    const router = autoCoordinationPrompt({ text: "a", attachments: [] }, []);
    const instructions = autoInstructions("/root", "person-facing");
    for (const prompt of [router, instructions]) {
      expect(prompt).toContain("a database query on a client environment");
      expect(prompt).not.toContain("a query on a client environment");
      expect(prompt).toContain(
        "A database query on a client environment goes to Chronos, the database specialist",
      );
      const chronos = prompt.split("\n").find((line) => line.includes("(chronos,")) ?? "";
      expect(chronos).toContain("Not for:");
      expect(chronos).not.toMatch(/Auto answers/);
      expect(chronos).not.toMatch(/read-only lookups or checks,/);
      const clio = prompt.split("\n").find((line) => line.includes("(clio,")) ?? "";
      expect(clio).toContain("a database query on a client environment (Chronos)");
    }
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

function prefixLength(prompt: string) {
  return prompt.indexOf("## This request");
}
