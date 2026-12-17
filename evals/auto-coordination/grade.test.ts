import {
  FRAMEWORK_AGENTS,
  FRAMEWORK_REVISION,
  NodeId,
  type AutoCoordinationProposal,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  AutoRouteSchema,
  DEFAULT_TASK_ID,
  autoRoutePassed,
  casePassed,
  type AutoRouteKind,
} from "./grade.ts";

const agent = (name: string) => {
  const found = FRAMEWORK_AGENTS.find((item) => item.name === name);
  if (found === undefined) throw new Error(`Unknown agent ${name}`);
  return found;
};
const decision = (
  action: "answer" | "consult" | "continue" | "delegate",
  fields: {
    taskId?: string;
    agent?: string;
    handoff?: string;
    topics?: ReadonlyArray<string>;
  } = {},
): AutoCoordinationProposal => ({
  action,
  taskId: fields.taskId === undefined ? null : NodeId.make(fields.taskId),
  agentSelection:
    fields.agent === undefined
      ? null
      : { id: agent(fields.agent).id, revision: FRAMEWORK_REVISION },
  handoff: fields.handoff ?? "handoff",
  ...(fields.topics === undefined ? {} : { topics: fields.topics }),
});
const one = [{ id: DEFAULT_TASK_ID }];

describe("casePassed, the router eval's grade", () => {
  it("passes an answer that names no task and no specialist", () => {
    expect(casePassed({ action: "answer", tasks: [] }, decision("answer"), undefined)).toBe(true);
  });

  it("fails an answer that carries a task id or a specialist", () => {
    const test = { action: "answer", tasks: [] };
    expect(casePassed(test, decision("answer", { taskId: "task-x" }), undefined)).toBe(false);
    expect(casePassed(test, decision("answer", { agent: "iris" }), agent("iris"))).toBe(false);
  });

  it("fails an action the case does not accept", () => {
    expect(
      casePassed(
        { action: "answer", tasks: [] },
        decision("delegate", { agent: "iris" }),
        agent("iris"),
      ),
    ).toBe(false);
  });

  it("accepts any action listed by the case", () => {
    const test = { action: ["answer", "consult"], tasks: [] };
    expect(casePassed(test, decision("answer"), undefined)).toBe(true);
    expect(casePassed(test, decision("consult"), undefined)).toBe(true);
    expect(casePassed(test, decision("delegate", { agent: "iris" }), agent("iris"))).toBe(false);
  });

  it("passes a delegation to a visible specialist and fails one without a known specialist", () => {
    const test = { action: "delegate", tasks: [] };
    expect(casePassed(test, decision("delegate", { agent: "athena" }), agent("athena"))).toBe(true);
    expect(casePassed(test, decision("delegate"), undefined)).toBe(false);
  });

  it("never passes a delegation to an executor the router must not see", () => {
    const test = { action: "delegate", tasks: [] };
    for (const name of ["hephaestus", "aglaia", "mnemosyne", "daedalus", "erodos"])
      expect(casePassed(test, decision("delegate", { agent: name }), agent(name))).toBe(false);
  });

  it("pins the specialist by name and by type", () => {
    const byName = { action: "delegate", agentName: "iris", tasks: [] };
    expect(casePassed(byName, decision("delegate", { agent: "iris" }), agent("iris"))).toBe(true);
    expect(casePassed(byName, decision("delegate", { agent: "apollo" }), agent("apollo"))).toBe(
      false,
    );
    const byType = { action: "delegate", agentType: "coordinator", tasks: [] };
    expect(casePassed(byType, decision("delegate", { agent: "iris" }), agent("iris"))).toBe(true);
    expect(casePassed(byType, decision("delegate", { agent: "helios" }), agent("helios"))).toBe(
      false,
    );
  });

  it("requires the handoff to contain and to omit the pinned text", () => {
    const test = {
      action: "delegate",
      handoffIncludes: "approved",
      handoffExcludes: "split",
      tasks: [],
    };
    const pick = (handoff: string) =>
      casePassed(test, decision("delegate", { agent: "iris", handoff }), agent("iris"));
    expect(pick("the design is approved")).toBe(true);
    expect(pick("nothing relevant")).toBe(false);
    expect(pick("approved, split into tasks")).toBe(false);
  });

  it("rejects a handoff that holds any of several excluded texts", () => {
    const test = {
      action: "delegate",
      handoffExcludes: ["Workflow entry", "context size"],
      tasks: [],
    };
    const pick = (handoff: string) =>
      casePassed(test, decision("delegate", { agent: "iris", handoff }), agent("iris"));
    expect(pick("add the header button")).toBe(true);
    expect(pick("add the header button and the Workflow entry")).toBe(false);
    expect(pick("reduce the context size")).toBe(false);
  });

  it("grades the first topic, the text a specialist receives, when the case pins it", () => {
    const test = {
      action: "continue",
      firstTopicIncludes: "green",
      firstTopicExcludes: ["release note", "sidebar"],
      tasks: one,
    };
    const pick = (topics: ReadonlyArray<string>, handoff = "handoff") =>
      casePassed(
        test,
        decision("continue", { taskId: DEFAULT_TASK_ID, topics, handoff }),
        undefined,
      );
    expect(pick(["Make the filter chip green", "Draft a release note"])).toBe(true);
    expect(pick(["Draft a release note", "Make the filter chip green"])).toBe(false);
    expect(pick(["Make the chip green, and draft a release note", "Other"])).toBe(false);
    expect(pick(["Make the filter chip green", "Other"], "release note leaks here")).toBe(true);
  });

  it("fails a case that pins the first topic when the router returned no topics", () => {
    const test = { action: "delegate", firstTopicExcludes: "context size", tasks: [] };
    const routed = decision("delegate", { agent: "iris" });
    expect(casePassed(test, routed, agent("iris"))).toBe(false);
    expect(casePassed(test, { ...routed, topics: null }, agent("iris"))).toBe(false);
    expect(casePassed(test, { ...routed, topics: ["a", "b"] }, agent("iris"))).toBe(true);
  });

  it("accepts a router decision whose topics are null", () => {
    const routed = { ...decision("delegate", { agent: "iris" }), topics: null };
    expect(casePassed({ action: "delegate", tasks: [] }, routed, agent("iris"))).toBe(true);
    expect(
      casePassed({ action: "delegate", topicCount: 2, tasks: [] }, routed, agent("iris")),
    ).toBe(false);
  });

  it("requires the pinned number of topics and ignores topics when the case pins none", () => {
    const pinned = { action: "delegate", topicCount: 2, tasks: [] };
    const withTopics = (topics?: ReadonlyArray<string>) =>
      decision("delegate", { agent: "iris", ...(topics === undefined ? {} : { topics }) });
    expect(casePassed(pinned, withTopics(["a", "b"]), agent("iris"))).toBe(true);
    expect(casePassed({ ...pinned, topicCount: 3 }, withTopics(["a", "b"]), agent("iris"))).toBe(
      false,
    );
    expect(casePassed(pinned, withTopics(), agent("iris"))).toBe(false);
    expect(
      casePassed({ action: "delegate", tasks: [] }, withTopics(["a", "b"]), agent("iris")),
    ).toBe(true);
    expect(casePassed({ action: "delegate", tasks: [] }, withTopics(), agent("iris"))).toBe(true);
  });

  it("expects the default task for a single-task continue and null for none", () => {
    expect(
      casePassed(
        { action: "continue", tasks: one },
        decision("continue", { taskId: DEFAULT_TASK_ID }),
        undefined,
      ),
    ).toBe(true);
    expect(
      casePassed(
        { action: "continue", tasks: one },
        decision("continue", { taskId: "task-x" }),
        undefined,
      ),
    ).toBe(false);
    expect(casePassed({ action: "consult", tasks: [] }, decision("consult"), undefined)).toBe(true);
    expect(
      casePassed(
        { action: "consult", tasks: [] },
        decision("consult", { taskId: "task-x" }),
        undefined,
      ),
    ).toBe(false);
  });

  it("expects the pinned task over the default one", () => {
    const test = { action: "continue", taskId: "task-pr-owner", tasks: one };
    expect(casePassed(test, decision("continue", { taskId: "task-pr-owner" }), undefined)).toBe(
      true,
    );
    expect(casePassed(test, decision("continue", { taskId: DEFAULT_TASK_ID }), undefined)).toBe(
      false,
    );
  });

  it("lets a case that accepts several actions consult no task or any listed task", () => {
    const test = { action: ["answer", "consult"], tasks: [{ id: NodeId.make("task-filter") }] };
    expect(casePassed(test, decision("consult"), undefined)).toBe(true);
    expect(casePassed(test, decision("consult", { taskId: "task-filter" }), undefined)).toBe(true);
    expect(casePassed(test, decision("consult", { taskId: "task-other" }), undefined)).toBe(false);
  });
});

const route = (kind: AutoRouteKind, fields: { taskId?: string; agent?: string } = {}) => ({
  route: kind,
  agentId: fields.agent === undefined ? null : agent(fields.agent).id,
  taskId: fields.taskId ?? null,
  deliverable: null as string | null,
  firstStep: "first step",
});

describe("autoRoutePassed, the Auto target's grade", () => {
  it("passes the route the case expects and fails any other", () => {
    expect(autoRoutePassed({ route: "answer" }, route("answer"), undefined)).toBe(true);
    expect(
      autoRoutePassed({ route: "answer" }, route("delegate", { agent: "iris" }), agent("iris")),
    ).toBe(false);
  });

  it("requires an answer to name no task and no specialist", () => {
    expect(
      autoRoutePassed({ route: "answer" }, route("answer", { taskId: "task-x" }), undefined),
    ).toBe(false);
    expect(
      autoRoutePassed({ route: "answer" }, route("answer", { agent: "iris" }), agent("iris")),
    ).toBe(false);
  });

  it("requires a delegation to name a visible specialist", () => {
    const test = { route: "delegate" } as const;
    expect(autoRoutePassed(test, route("delegate", { agent: "iris" }), agent("iris"))).toBe(true);
    expect(autoRoutePassed(test, route("delegate"), undefined)).toBe(false);
  });

  it("never passes a delegation to an executor, even when the case pins its name", () => {
    const test = { route: "delegate", agentName: "hephaestus" } as const;
    expect(
      autoRoutePassed(test, route("delegate", { agent: "hephaestus" }), agent("hephaestus")),
    ).toBe(false);
  });

  it("pins the specialist by name and by type", () => {
    const byName = { route: "delegate", agentName: "iris" } as const;
    expect(autoRoutePassed(byName, route("delegate", { agent: "apollo" }), agent("apollo"))).toBe(
      false,
    );
    const byType = { route: "delegate", agentType: "coordinator" } as const;
    expect(autoRoutePassed(byType, route("delegate", { agent: "iris" }), agent("iris"))).toBe(true);
    expect(autoRoutePassed(byType, route("delegate", { agent: "helios" }), agent("helios"))).toBe(
      false,
    );
  });

  it("pins the task the route names", () => {
    const test = { route: "check_pending", taskId: "task-api" } as const;
    expect(autoRoutePassed(test, route("check_pending", { taskId: "task-api" }), undefined)).toBe(
      true,
    );
    expect(autoRoutePassed(test, route("check_pending", { taskId: "task-x" }), undefined)).toBe(
      false,
    );
    expect(autoRoutePassed(test, route("check_pending"), undefined)).toBe(false);
  });
});

describe("autoRoutePassed with a deliverable the route must not act on", () => {
  const test = {
    route: "delegate",
    agentType: "coordinator",
    deliverableExcludes: ["header", "linked issue"],
  } as const;
  const delegation = (deliverable: string | null, firstStep = "first step") => ({
    ...route("delegate", { agent: "iris" }),
    deliverable,
    firstStep,
  });

  it("passes a delegation whose deliverable is another one, whatever the step says about the excluded one", () => {
    expect(autoRoutePassed(test, delegation("Workflow entry in the sidebar"), agent("iris"))).toBe(
      true,
    );
    expect(
      autoRoutePassed(
        test,
        delegation(
          "Workflow entry in the sidebar",
          "Delegate the sidebar entry, leaving the header button task untouched.",
        ),
        agent("iris"),
      ),
    ).toBe(true);
  });

  it("fails a delegation whose deliverable is the excluded one, whatever the case", () => {
    expect(autoRoutePassed(test, delegation("Thread HEADER button"), agent("iris"))).toBe(false);
    expect(autoRoutePassed(test, delegation("the Linked Issue button"), agent("iris"))).toBe(false);
  });

  it("fails a delegation that reports no deliverable when the case pins one", () => {
    expect(autoRoutePassed(test, delegation(null), agent("iris"))).toBe(false);
  });

  it("grades nothing on the deliverable when the case pins none", () => {
    expect(
      autoRoutePassed({ route: "delegate" }, delegation("Thread header button"), agent("iris")),
    ).toBe(true);
  });
});

describe("autoRoutePassed with several accepted tasks", () => {
  const test = { route: "check_pending", taskId: ["task-api", "task-tests"] } as const;

  it("passes a check on any listed task and fails an unlisted or missing one", () => {
    expect(autoRoutePassed(test, route("check_pending", { taskId: "task-api" }), undefined)).toBe(
      true,
    );
    expect(autoRoutePassed(test, route("check_pending", { taskId: "task-tests" }), undefined)).toBe(
      true,
    );
    expect(autoRoutePassed(test, route("check_pending", { taskId: "task-x" }), undefined)).toBe(
      false,
    );
    expect(autoRoutePassed(test, route("check_pending"), undefined)).toBe(false);
  });
});

describe("AutoRouteSchema, the boundary for the model's reported route", () => {
  const decode = Schema.decodeUnknownExit(AutoRouteSchema);
  const reported = {
    route: "reply",
    agentId: null,
    taskId: null,
    deliverable: null,
    firstStep: "Write the reply.",
  };

  it("accepts every route the turn contract names, reply included", () => {
    for (const kind of ["answer", "delegate", "continue", "consult", "check_pending", "reply"])
      expect(decode({ ...reported, route: kind })._tag).toBe("Success");
  });

  it("rejects a route the contract does not name and a missing field", () => {
    expect(decode({ ...reported, route: "wait" })._tag).toBe("Failure");
    expect(decode({ route: "reply", agentId: null, taskId: null, firstStep: "x" })._tag).toBe(
      "Failure",
    );
  });

  it("grades a reply that names no task and no specialist", () => {
    expect(autoRoutePassed({ route: "reply" }, route("reply"), undefined)).toBe(true);
    expect(autoRoutePassed({ route: "reply" }, route("check_pending"), undefined)).toBe(false);
  });
});
