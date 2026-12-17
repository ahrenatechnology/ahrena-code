import { NodeId } from "@t3tools/contracts";
import { t3CodeOrchestrationSections } from "@t3tools/provider-core/server/orchestrationInstructions";
import { describe, expect, it } from "vite-plus/test";
import { autoInstructions } from "../../apps/server/src/ahrena/autoInstructions.ts";
import { acceptedDelegationContext } from "../../apps/server/src/ahrena/autoCoordination.ts";
import { frameworkPersonFacingText } from "../../apps/server/src/ahrena/frameworkRuntime.ts";
import { AUTO_CASES, autoSystemPrompt, autoTurnPrompt, type AutoCase } from "./auto-target.ts";

const baseCase: AutoCase = {
  id: "case",
  source: "test",
  memory: [],
  tasks: [],
  turn: { kind: "message", text: "Hello." },
  route: "answer",
};

describe("autoSystemPrompt", () => {
  const prompt = autoSystemPrompt();
  const instructions = autoInstructions(
    "/home/user/.ahrena/framework",
    frameworkPersonFacingText(),
  );
  const sections = t3CodeOrchestrationSections(true, true, true);

  it("contains Auto's instructions", () => {
    expect(prompt).toContain(instructions);
  });

  it("contains every orchestration section Auto receives", () => {
    for (const section of sections) expect(prompt).toContain(section);
  });

  it("puts the orchestration sections first and Auto's instructions last, as the runtime appends them", () => {
    const positions = sections.map((section) => prompt.indexOf(section));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(prompt.indexOf(instructions)).toBeGreaterThan(positions[positions.length - 1] ?? -1);
    expect(prompt.endsWith(instructions)).toBe(true);
  });
});

describe("autoTurnPrompt", () => {
  it("renders none when no routing correction was found", () => {
    expect(autoTurnPrompt(baseCase)).toContain(
      "Memory entries found when searching for routing corrections: none",
    );
  });

  it("renders the memory entries when corrections were found", () => {
    const rendered = autoTurnPrompt({ ...baseCase, memory: ["Answer reviews inline."] });
    expect(rendered).toContain('corrections: ["Answer reviews inline."]');
    expect(rendered).not.toContain("corrections: none");
  });

  it("frames a user message as a message from the user", () => {
    expect(autoTurnPrompt(baseCase)).toContain('a message from the user: "Hello."');
  });

  it("frames a wake turn as a completion wake from the runtime", () => {
    const rendered = autoTurnPrompt({
      ...baseCase,
      tasks: [
        {
          id: NodeId.make("task-a"),
          status: "completed",
          title: "A",
          prompt: "Do A.",
          result: "Done.",
        },
      ],
      turn: { kind: "wake", text: "Task task-a finished." },
    });
    expect(rendered).toContain('a completion wake from the runtime: "Task task-a finished."');
    expect(rendered).not.toContain("a message from the user");
    expect(rendered).toContain('"taskId":"task-a"');
  });
});

describe("autoTurnPrompt runtime context", () => {
  it("renders the runtime's accepted-delegation context after the turn when the case carries one", () => {
    const rendered = autoTurnPrompt({ ...baseCase, runtimeContext: "Delegation accepted." });
    expect(rendered).toContain("Runtime decision for this request:");
    expect(rendered.indexOf("Delegation accepted.")).toBeGreaterThan(
      rendered.indexOf('a message from the user: "Hello."'),
    );
  });

  it("renders no runtime decision when the case carries no context", () => {
    expect(autoTurnPrompt(baseCase)).not.toContain("Runtime decision");
  });
});

describe("auto-routes-remaining-topics (#298/AC-2)", () => {
  const found = AUTO_CASES.find((item) => item.id === "auto-routes-remaining-topics");
  const remaining = [
    "add a Workflow entry to the sidebar",
    "reduce the context size sent on every turn",
  ];

  it("exists and pins a delegation to a coordinator, never an executor and never a reply", () => {
    expect(found?.route).toBe("delegate");
    expect(found?.agentType).toBe("coordinator");
  });

  it("carries the context the production helper builds for two remaining topics", () => {
    expect(found?.runtimeContext).toBe(
      acceptedDelegationContext("ahrena-engineering-frontend:iris", remaining),
    );
    expect(found?.runtimeContext).toContain("<remaining_topics>");
  });

  it("shows the first topic as a task already delegated", () => {
    expect(found?.tasks).toHaveLength(1);
    expect(found?.tasks[0]?.status).toBe("pending");
  });
});

describe("AUTO_CASES", () => {
  it("gives every case a unique id", () => {
    const ids = AUTO_CASES.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
