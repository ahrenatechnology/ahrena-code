import { NodeId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  acceptedDelegationContext,
  acceptedFollowupContext,
  autoCoordinationPrompt,
  autoRecoveryText,
  splitTopics,
} from "./autoCoordination.ts";
import { autoExportText, autoInstructions } from "./autoInstructions.ts";
import {
  AUTO_HIDDEN_AGENT_NAMES,
  AUTO_ROUTING_CRITERIA,
  AUTO_START_INLINE,
} from "./autoRouting.ts";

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

  it("#298/AC-1 splits a decision with two or more topics into the first topic and the rest", () => {
    expect(splitTopics(["A", "B", "C"])).toEqual({ first: "A", remaining: ["B", "C"] });
    expect(splitTopics(["A", "B"])).toEqual({ first: "A", remaining: ["B"] });
  });

  it("#298/AC-3 leaves a decision with no topics, or fewer than two, unsplit", () => {
    expect(splitTopics(undefined)).toBeNull();
    expect(splitTopics(null)).toBeNull();
    expect(splitTopics([])).toBeNull();
    expect(splitTopics(["A"])).toBeNull();
  });

  it("#298/AC-2 names the remaining topics in Auto's turn context after the first delegation", () => {
    const context = acceptedDelegationContext("framework:apollo", [
      "Add a Workflow entry",
      "Cut the context size",
    ]);
    expect(context).toContain("framework:apollo");
    expect(context).toContain("Add a Workflow entry");
    expect(context).toContain("Cut the context size");
    expect(context).toMatch(/one task per independent deliverable and owner/i);
    expect(context).toContain("never two parallel tasks on the same files");
    expect(context).toMatch(/answer (it|each) (inline|here)/i);
    expect(context).toMatch(/none is lost/i);
  });

  it("#298/AC-3 keeps Auto's turn context exactly as before when there are no remaining topics", () => {
    const before =
      "The runtime accepted delegation to framework:apollo. The specialist work is pending. Do not delegate this request again.";
    expect(acceptedDelegationContext("framework:apollo")).toBe(before);
    expect(acceptedDelegationContext("framework:apollo", [])).toBe(before);
  });

  it("#298/AC-1 asks the router for topics, one per independent deliverable and owner", () => {
    const prompt = autoCoordinationPrompt({ text: "a and b", attachments: [] }, []);
    expect(prompt).toMatch(/topics/);
    expect(prompt).toMatch(/one task per independent deliverable and owner/i);
    expect(prompt).toContain("Never run two parallel tasks on the same files");
  });

  it("#298/AC-1 keeps the first child's handoff to the first topic and returns topics only for delegate or continue", () => {
    const prompt = autoCoordinationPrompt({ text: "a and b", attachments: [] }, []);
    expect(prompt).toContain(
      "When you return topics, handoff carries only the first topic's objective, constraints and acceptance criteria; each remaining topic states its own in its entry,",
    );
    expect(prompt).toMatch(/topics only with action delegate or continue, otherwise null/i);
    expect(prompt).toContain("handoff names no remaining topic, not even to exclude it");
  });

  it("#298/AC-2 names the remaining topics after a follow-up to the existing child", () => {
    const context = acceptedFollowupContext("framework:athena", "child-1", [
      "Draft a release note",
    ]);
    expect(context).toContain("framework:athena");
    expect(context).toContain("child-1");
    expect(context).toContain("Do not send the first topic again.");
    expect(context).toContain("Draft a release note");
    expect(context).toMatch(/none is lost/i);
  });

  it("#298/AC-3 keeps the follow-up context exactly as before when there are no remaining topics", () => {
    expect(acceptedFollowupContext("framework:athena", "child-1")).toBe(
      "The runtime accepted this request in existing specialist framework:athena, child child-1. Work remains pending. Do not send it again.",
    );
  });

  it("#298/AC-4 points the start-inline criterion at the delegation triggers, in both places it is read", () => {
    expect(AUTO_START_INLINE).toMatch(
      /delegate when a delegation trigger in the routing criteria appears\.$/,
    );
    expect(AUTO_START_INLINE).not.toContain("a trigger below");
  });

  it("#298/AC-4 recovers by starting inline per the shared criteria, never forcing delegation", () => {
    const recovery = autoRecoveryText("", "Explain the existing findings");
    expect(recovery).toContain(AUTO_START_INLINE);
    expect(recovery).toContain("Explain the existing findings");
    expect(recovery).not.toMatch(/delegate the request to a canonical specialist/i);
    expect(recovery).toMatch(/already answered/i);
    expect(recovery).toContain("This is the only automatic recovery attempt.");
    expect(autoRecoveryText("Active tasks.\n\n", "x").startsWith("Active tasks.")).toBe(true);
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
});

function prefixLength(prompt: string) {
  return prompt.indexOf("## This request");
}
