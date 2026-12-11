import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { WorkflowGraph, WorkflowGraphNode } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readWorkflowGraphs } from "./WorkflowGraphReader.ts";

const fixture = Effect.fn("fixture")(function* (name: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.readFileString(
    path.join(import.meta.dirname, "../../../../evals/workflow-authoring/fixtures", name),
  );
});

const only = (source: string): WorkflowGraph => {
  const { graphs, problems } = readWorkflowGraphs(source);
  assert.deepStrictEqual(problems, []);
  assert.lengthOf(graphs, 1);
  return graphs[0]!.graph;
};

const find = (graph: WorkflowGraph, kind: WorkflowGraphNode["kind"], name?: string) => {
  const found = graph.nodes.filter(
    (node) => node.kind === kind && (name === undefined || node.name === name),
  );
  assert.lengthOf(found, 1, `${kind} ${name ?? ""}`);
  return found[0]!;
};

const out = (graph: WorkflowGraph, from: WorkflowGraphNode) =>
  graph.edges.filter((edge) => edge.from === from.id);

const target = (graph: WorkflowGraph, edge: { readonly to: string }) =>
  graph.nodes.find((node) => node.id === edge.to)!;

/** Every kind and name in the order the nodes were found, for a whole-graph comparison. */
const outline = (graph: WorkflowGraph) =>
  graph.nodes.map((node) => `${node.kind}:${node.name ?? node.pattern ?? node.label}`);

it("recognizes canonical and legacy workflow namespaces without treating external objects as the API", () => {
  for (const namespace of ["Ahrena", "T3"]) {
    for (const source of [
      `${namespace}.workflow("example", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () { yield* ${namespace}.step("work", Effect.succeed(1)); }));`,
      `const { workflow: define, step: run } = ${namespace}; define("example", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () { yield* run("work", Effect.succeed(1)); }));`,
    ]) {
      const graph = only(source);
      assert.isDefined(find(graph, "step", "work"));
    }
  }
  assert.lengthOf(readWorkflowGraphs(`External.workflow("example", {}, () => {});`).graphs, 0);
});

it.effect("#126/AC-1 an entry node carries each trigger in the words a summary gives", () =>
  Effect.gen(function* () {
    const todo = only(yield* fixture("scheduled-agent-then-approval.ts"));
    assert.deepStrictEqual(
      todo.entries.map((id) => todo.nodes.find((node) => node.id === id)?.label),
      ["daily at 09:00 on Mon, Tue, Wed, Thu, Fri"],
    );
    const watch = only(yield* fixture("webhook-filter-and-dedupe.ts"));
    assert.deepStrictEqual(
      watch.entries.map((id) => watch.nodes.find((node) => node.id === id)?.label),
      ["webhook deploys"],
    );
    const many = only(`const { workflow, every, issues, pullRequests, wait } = T3;
workflow(
  "many",
  {
    version: 1,
    payload: Schema.Struct({}),
    triggers: [
      every("1 hour"),
      issues.opened({ project: "proj-1", labels: ["bug"] }),
      pullRequests.opened({ project: "proj-2" }),
      T3.daily("9:00"),
    ],
  },
  Effect.fn(function* () {
    yield* wait("go", { returns: Schema.String });
  }),
);`);
    assert.deepStrictEqual(
      many.entries.map((id) => many.nodes.find((node) => node.id === id)?.label),
      ["every 1h", "new issues in proj-1", "new pull requests in proj-2", "daily at 9:00"],
    );
    // Every entry leads on to the first step.
    const first = find(many, "wait", "go");
    assert.deepStrictEqual(
      many.edges.filter((edge) => edge.to === first.id).map((edge) => edge.from),
      many.entries,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("#126/AC-1 a workflow no trigger starts is entered by hand", () =>
  Effect.sync(() => {
    const graph = only(`T3.workflow("manual", { version: 1, payload: Schema.Struct({}) }, () =>
  T3.step("only", { returns: Schema.Void }, Effect.void),
);`);
    assert.deepStrictEqual(
      graph.entries.map((id) => graph.nodes.find((node) => node.id === id)?.label),
      ["started by hand"],
    );
  }),
);

it.effect("#126/AC-2 each primitive of the body is one node with its name and kind", () =>
  Effect.sync(() => {
    const { graphs, problems } =
      readWorkflowGraphs(`const { workflow, step, agent, ask, wait, sleep, invoke, pullRequests } = T3;
const child = workflow("child", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);
workflow(
  "parent",
  { version: 1, payload: Schema.Struct({}) },
  Effect.fn(function* () {
    yield* step("read", { returns: Schema.Number }, Effect.succeed(1));
    yield* step.try("try-read", { returns: Schema.Number }, Effect.succeed(1));
    yield* agent("plan", { project: "p", brief: "plan" });
    yield* agent.try("plan-again", { project: "p", brief: "plan" });
    yield* ask("ship", { title: "Ship?", choices: ["yes", "no"] });
    yield* wait("go", { returns: Schema.String });
    yield* sleep("rest", "1 hour");
    yield* invoke("review", child, {});
    yield* pullRequests.wait("checks", { project: "p", url: "u" }, { until: "checks" });
  }),
);`);
    assert.deepStrictEqual(problems, []);
    assert.deepStrictEqual(
      graphs.map(({ graph }) => graph.workflow),
      ["child", "parent"],
    );
    const graph = graphs[1]!.graph;
    const body = graph.nodes.filter((node) => node.kind !== "trigger");
    assert.deepStrictEqual(
      body.map((node) => [node.kind, node.name, node.try]),
      [
        ["step", "read", undefined],
        ["step", "try-read", true],
        ["agent", "plan", undefined],
        ["agent", "plan-again", true],
        ["ask", "ship", undefined],
        ["wait", "go", undefined],
        ["sleep", "rest", undefined],
        ["invoke", "review", undefined],
        ["pullRequestWait", "checks", undefined],
      ],
    );
    assert.strictEqual(find(graph, "invoke", "review").invokes, "child");
    // One straight line: each node leads to the next.
    assert.deepStrictEqual(
      graph.edges.map((edge) => edge.kind),
      new Array(body.length).fill("sequence"),
    );
  }),
);

it.effect("#126/AC-2 a name built from a constant or a template is a pattern", () =>
  Effect.sync(() => {
    const graph = only(`const { workflow, step, agent } = T3;
const PREFIX = "check";
workflow("names", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* step(PREFIX, { returns: Schema.Void }, Effect.void);
  yield* step(\`\${PREFIX}-final\`, { returns: Schema.Void }, Effect.void);
  yield* agent("a-" + PREFIX, { project: "p", brief: "x" });
  yield* step(\`item-\${Date.now()}\`, { returns: Schema.Void }, Effect.void);
}));`);
    assert.deepStrictEqual(
      graph.nodes
        .filter((node) => node.kind !== "trigger")
        .map((node) => [node.name, node.pattern]),
      [
        ["check", undefined],
        ["check-final", undefined],
        ["a-check", undefined],
        [undefined, "item-{}"],
      ],
    );
  }),
);

it.effect(
  "#126/AC-2 a name built at run time is an unnamed node labelled with its expression",
  () =>
    Effect.sync(() => {
      const graph =
        only(`T3.workflow("dynamic", { version: 1, payload: Schema.Struct({ kind: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* T3.step(payload.kind, { returns: Schema.Void }, Effect.void);
  }));`);
      const node = find(graph, "step");
      assert.strictEqual(node.name, undefined);
      assert.strictEqual(node.pattern, undefined);
      assert.strictEqual(node.label, "payload.kind");
    }),
);

it.effect("#126/AC-3 an ask whose answer stops the run has one branch edge per path", () =>
  Effect.gen(function* () {
    const graph = only(yield* fixture("scheduled-agent-then-approval.ts"));
    assert.deepStrictEqual(outline(graph), [
      "trigger:daily at 09:00 on Mon, Tue, Wed, Thu, Fri",
      "agent:list",
      "stop:no TODO comments",
      "ask:fix",
      "stop:not approved",
      "agent:fix-them",
    ]);
    const list = find(graph, "agent", "list");
    assert.deepStrictEqual(
      out(graph, list).map((edge) => [edge.kind, target(graph, edge).label, edge.condition]),
      [
        ["branch", "no TODO comments", "found.value.todos.length === 0"],
        ["branch", "fix", "else"],
      ],
    );
    const fix = find(graph, "ask", "fix");
    assert.deepStrictEqual(
      out(graph, fix).map((edge) => [edge.kind, target(graph, edge).label, edge.condition]),
      [
        ["branch", "not approved", 'Option.isNone(answer) || answer.value.choice === "skip"'],
        ["branch", "fix-them", "else"],
      ],
    );
    // A stop ends the run: nothing leaves it.
    assert.deepStrictEqual(out(graph, find(graph, "stop", "no TODO comments")), []);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("#126/AC-3 if, else if, else and switch each draw their own paths", () =>
  Effect.sync(() => {
    const graph = only(`const { workflow, agent, step, stop, skip } = T3;
workflow("paths", { version: 1, payload: Schema.Struct({ n: Schema.Number }) }, Effect.fn(function* (payload) {
  const a = yield* agent("a", { project: "p", brief: "x" });
  if (a.value === 1) {
    yield* step("one", { returns: Schema.Void }, Effect.void);
  } else if (a.value === 2) {
    yield* step("two", { returns: Schema.Void }, Effect.void);
  } else {
    return yield* skip("neither");
  }
  switch (payload.n) {
    case 1:
      yield* step("case-one", { returns: Schema.Void }, Effect.void);
      break;
    default:
      return yield* stop("other");
  }
  yield* step("after", { returns: Schema.Void }, Effect.void);
}));`);
    const a = find(graph, "agent", "a");
    assert.deepStrictEqual(
      out(graph, a).map((edge) => [target(graph, edge).label, edge.condition]),
      [
        ["one", "a.value === 1"],
        ["two", "a.value === 2"],
        ["neither", "else"],
      ],
    );
    const afterIf = ["one", "two"].map((name) => find(graph, "step", name));
    for (const node of afterIf) {
      assert.deepStrictEqual(
        out(graph, node).map((edge) => [edge.kind, target(graph, edge).label, edge.condition]),
        [
          ["branch", "case-one", "case 1"],
          ["branch", "other", "default"],
        ],
      );
    }
    const caseOne = find(graph, "step", "case-one");
    assert.deepStrictEqual(
      out(graph, caseOne).map((edge) => target(graph, edge).label),
      ["after"],
    );
    const stopped = find(graph, "stop", "other");
    assert.deepStrictEqual(
      graph.edges.filter((edge) => edge.to === stopped.id).map((edge) => edge.condition),
      ["default", "default"],
    );
    assert.strictEqual(find(graph, "skip").label, "neither");
  }),
);

it.effect("#126/AC-4 a step named at run time inside a loop is a node in a repeat group", () =>
  Effect.sync(() => {
    const graph = only(`const { workflow, step, agent } = T3;
workflow("sweep", { version: 1, payload: Schema.Struct({ files: Schema.Array(Schema.String) }) },
  Effect.fn(function* (payload) {
    for (const [i, file] of payload.files.entries()) {
      yield* step(\`check-\${i}\`, { returns: Schema.Void }, Effect.void);
    }
    yield* agent("report", { project: "p", brief: "x" });
  }));`);
    const check = graph.nodes.find((node) => node.pattern === "check-{}")!;
    assert.strictEqual(check.kind, "step");
    assert.lengthOf(graph.groups, 1);
    const group = graph.groups[0]!;
    assert.strictEqual(group.kind, "repeat");
    assert.notStrictEqual(group.parallel, true);
    assert.strictEqual(check.group, group.id);
    // The loop comes back to its first node, and the run goes on past it.
    assert.deepStrictEqual(
      graph.edges.filter((edge) => edge.kind === "repeat").map((edge) => [edge.from, edge.to]),
      [[check.id, check.id]],
    );
    const report = find(graph, "agent", "report");
    assert.strictEqual(report.group, undefined);
    assert.deepStrictEqual(
      graph.edges.filter((edge) => edge.to === report.id).map((edge) => edge.from),
      [check.id],
    );
  }),
);

it.effect("#126/AC-4 a loop is parallel when its concurrency is more than one", () =>
  Effect.sync(() => {
    const sources = [
      `Effect.forEach(files, (file) => T3.agent(\`scan-\${file}\`, { project: "p", brief: "x" }), { concurrency: 4 })`,
      `Effect.all(files.map((file) => T3.agent(\`scan-\${file}\`, { project: "p", brief: "x" })), { concurrency: "unbounded" })`,
    ];
    for (const loop of sources) {
      const graph =
        only(`T3.workflow("fan-out", { version: 1, payload: Schema.Struct({ files: Schema.Array(Schema.String) }) },
  Effect.fn(function* (payload) {
    const files = payload.files;
    yield* ${loop};
  }));`);
      const scan = graph.nodes.find((node) => node.pattern === "scan-{}")!;
      assert.strictEqual(scan.kind, "agent");
      assert.deepStrictEqual(
        graph.groups.map((group) => [group.kind, group.parallel]),
        [["repeat", true]],
      );
      assert.strictEqual(scan.group, graph.groups[0]!.id);
    }
    const slow =
      only(`T3.workflow("one-by-one", { version: 1, payload: Schema.Struct({ files: Schema.Array(Schema.String) }) },
  Effect.fn(function* (payload) {
    yield* Effect.forEach(payload.files, (file) => T3.agent(\`scan-\${file}\`, { project: "p", brief: "x" }));
  }));`);
    assert.deepStrictEqual(
      slow.groups.map((group) => [group.kind, group.parallel]),
      [["repeat", undefined]],
    );
  }),
);

it.effect(
  "#126/AC-4 Effect.all over a list of effects draws them in parallel only with concurrency",
  () =>
    Effect.sync(() => {
      const together = only(`const { workflow, agent } = T3;
workflow("both", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* Effect.all([agent("a", { project: "p", brief: "x" }), agent("b", { project: "p", brief: "x" })], { concurrency: 2 });
  yield* agent("c", { project: "p", brief: "x" });
}));`);
      const a = find(together, "agent", "a");
      const b = find(together, "agent", "b");
      const c = find(together, "agent", "c");
      assert.deepStrictEqual(
        together.edges.filter((edge) => edge.kind === "parallel").map((edge) => edge.to),
        [a.id, b.id],
      );
      assert.deepStrictEqual(
        together.edges.filter((edge) => edge.to === c.id).map((edge) => edge.from),
        [a.id, b.id],
      );
      assert.deepStrictEqual(
        together.groups.map((group) => group.kind),
        ["parallel"],
      );
      const apart = only(`const { workflow, agent } = T3;
workflow("either", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* Effect.all([agent("a", { project: "p", brief: "x" }), agent("b", { project: "p", brief: "x" })]);
}));`);
      assert.deepStrictEqual(apart.groups, []);
      assert.deepStrictEqual(
        apart.edges.filter((edge) => edge.kind !== "sequence"),
        [],
      );
    }),
);

it.effect(
  "#126/AC-2 a pool is a group with its queue node, and a concurrency limit queues first",
  () =>
    Effect.sync(() => {
      const graph = only(`const { workflow, within, agent, step } = T3;
workflow("release", { version: 1, payload: Schema.Struct({}), concurrency: 1 }, Effect.fn(function* () {
  yield* within("builders", { limit: 4 }, agent("build", { project: "p", brief: "x" }));
  yield* within("deploy", { limit: 1 }, Effect.gen(function* () {
    yield* step("deploy", { returns: Schema.Void }, Effect.void);
  }));
}));`);
      assert.deepStrictEqual(
        graph.nodes.filter((node) => node.kind === "queue").map((node) => node.pool),
        ["release", "builders", "deploy"],
      );
      assert.deepStrictEqual(
        graph.groups.map((group) => [group.kind, group.label]),
        [
          ["pool", "builders"],
          ["pool", "deploy"],
        ],
      );
      const build = find(graph, "agent", "build");
      assert.strictEqual(graph.groups.find((group) => group.id === build.group)?.label, "builders");
      const deploy = find(graph, "step", "deploy");
      assert.strictEqual(graph.groups.find((group) => group.id === deploy.group)?.label, "deploy");
      // The run's own place comes before anything else in the body.
      assert.strictEqual(graph.nodes.find((node) => node.kind === "queue")?.group, undefined);
    }),
);

it.effect("#126/AC-2 onEnd is one cleanup node that every end of the run leads to", () =>
  Effect.sync(() => {
    const graph = only(`const { workflow, step, stop, wait } = T3;
workflow("cleaning", {
  version: 1,
  payload: Schema.Struct({}),
  onEnd: () => Effect.void,
}, Effect.fn(function* () {
  const go = yield* wait("go", { returns: Schema.String });
  if (Option.isNone(go)) return yield* stop("no go");
  yield* step("work", { returns: Schema.Void }, Effect.void);
}));`);
    const cleanup = graph.nodes.find((node) => node.cleanup === true)!;
    assert.strictEqual(cleanup.name, "onEnd");
    assert.deepStrictEqual(
      graph.edges
        .filter((edge) => edge.to === cleanup.id)
        .map((edge) => graph.nodes.find((node) => node.id === edge.from)?.label)
        .toSorted(),
      ["no go", "work"],
    );
  }),
);

it.effect("#126/AC-5 a file with several workflows yields one graph per call, in order", () =>
  Effect.sync(() => {
    const source = `const { workflow, step } = T3;
const VERSION = 3;
const NAME = "second";
export default [
  workflow("first", { version: 1, payload: Schema.Struct({}) }, () =>
    step("a", { returns: Schema.Void }, Effect.void),
  ),
  workflow(NAME, { version: VERSION, payload: Schema.Struct({}) }, () =>
    step("b", { returns: Schema.Void }, Effect.void),
  ),
  workflow(\`dyn-\${Date.now()}\`, { version: Number(process.env.V), payload: Schema.Struct({}) }, () =>
    step("c", { returns: Schema.Void }, Effect.void),
  ),
];`;
    const { graphs, problems } = readWorkflowGraphs(source);
    assert.deepStrictEqual(problems, []);
    assert.deepStrictEqual(
      graphs.map(({ line, graph }) => [line, graph.workflow, graph.version]),
      [
        [5, "first", 1],
        [8, "second", 3],
        [11, "dyn-{}", null],
      ],
    );
    assert.deepStrictEqual(
      graphs.map(({ graph }) =>
        graph.nodes.filter((node) => node.kind === "step").map((n) => n.name),
      ),
      [["a"], ["b"], ["c"]],
    );
  }),
);

it.effect("#126/AC-5 the line is where a call's callee is written, also for T3.workflow", () =>
  Effect.sync(() => {
    const { graphs } = readWorkflowGraphs(`
T3.workflow("x", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);

T3
  .workflow("y", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);
`);
    assert.deepStrictEqual(
      graphs.map(({ line }) => line),
      [2, 5],
    );
  }),
);

it.effect("#126/AC-5 the fixtures each read as one workflow", () =>
  Effect.gen(function* () {
    const stamp = only(yield* fixture("replay-keeps-what-it-read.ts"));
    assert.deepStrictEqual(outline(stamp), [
      "trigger:started by hand",
      "step:read-time",
      "wait:go",
      "stop:no signal",
    ]);
    const module = only(yield* fixture("replay-keeps-in-a-module.ts"));
    assert.deepStrictEqual(
      module.nodes.map((node) => node.kind),
      ["trigger", "wait", "stop"],
    );
    const outside = only(yield* fixture("replay-reads-outside-a-step.ts"));
    assert.deepStrictEqual(
      outside.nodes.map((node) => node.kind),
      ["trigger", "wait", "stop"],
    );
    const watch = only(yield* fixture("webhook-filter-and-dedupe.ts"));
    assert.deepStrictEqual(outline(watch), [
      "trigger:webhook deploys",
      "stop:the deploy did not fail",
      "agent:investigate",
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("#126/AC-5 a helper of the same file is read inline", () =>
  Effect.sync(() => {
    const graph = only(`const { workflow, step, agent } = T3;
const prepare = Effect.fn(function* (what) {
  yield* step("fetch", { returns: Schema.Void }, Effect.void);
  yield* agent("digest", { project: "p", brief: what });
});
function finish() {
  return step("publish", { returns: Schema.Void }, Effect.void);
}
workflow("helpers", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* prepare("x");
  yield* finish();
}));`);
    assert.deepStrictEqual(outline(graph), [
      "trigger:started by hand",
      "step:fetch",
      "agent:digest",
      "step:publish",
    ]);
    assert.deepStrictEqual(graph.gaps, []);
  }),
);

it.effect("#126/AC-7 what the reader cannot see is an opaque node and a gap, never an error", () =>
  Effect.sync(() => {
    const graph = only(`import { review } from "./helpers/review.ts";
const { workflow, step } = T3;
const recurse = Effect.fn(function* (n) {
  yield* step("again", { returns: Schema.Void }, Effect.void);
  yield* recurse(n - 1);
});
workflow("blind", { version: 1, payload: Schema.Struct({ kind: Schema.String }) }, Effect.fn(function* (payload) {
  yield* review(payload);
  yield* handlers[payload.kind]();
  yield* recurse(2);
  yield* step("last", { returns: Schema.Void }, Effect.void);
}));`);
    const opaque = graph.nodes.filter((node) => node.kind === "opaque");
    assert.deepStrictEqual(
      opaque.map((node) => node.label),
      ["review(payload)", "handlers[payload.kind]()", "recurse(n - 1)"],
    );
    assert.lengthOf(graph.gaps, 3);
    assert.deepStrictEqual(
      graph.gaps.map((gap) => gap.line),
      [8, 9, 5],
    );
    // The reading goes on past what it cannot see.
    assert.deepStrictEqual(
      graph.nodes.filter((node) => node.kind === "step").map((node) => node.name),
      ["again", "last"],
    );
  }),
);

it.effect("#126/AC-7 a body that is not in the file is one opaque node", () =>
  Effect.sync(() => {
    const graph = only(`import { reviewBody } from "./review.ts";
T3.workflow("review", { version: 1, payload: Schema.Struct({}) }, reviewBody);`);
    assert.deepStrictEqual(
      graph.nodes.filter((node) => node.kind === "opaque").map((node) => node.label),
      ["reviewBody"],
    );
    assert.lengthOf(graph.gaps, 1);
  }),
);

it.effect("#126/AC-7 a trigger the file does not write out is shown as written, with a gap", () =>
  Effect.sync(() => {
    const graph = only(
      `T3.workflow("odd", { version: 1, payload: Schema.Struct({}), triggers: [makeTrigger()] }, () => Effect.void);`,
    );
    assert.deepStrictEqual(
      graph.entries.map((id) => graph.nodes.find((node) => node.id === id)?.label),
      ["makeTrigger()"],
    );
    assert.lengthOf(graph.gaps, 1);
  }),
);

it.effect(
  "#126/AC-7 source that does not parse gives problems and no graph for what is broken",
  () =>
    Effect.sync(() => {
      const { problems } = readWorkflowGraphs(`T3.workflow(\n  'x',\n];\n`);
      assert.isAbove(problems.length, 0);
      assert.isDefined(problems[0]?.line);
    }),
);

it.effect("#126/AC-8 reading never runs the source", () =>
  Effect.sync(() => {
    const witness = "graphReaderRanTheSource";
    Reflect.deleteProperty(globalThis, witness);
    const reading = readWorkflowGraphs(`globalThis.${witness} = true;
throw new Error("this file must not run");
T3.workflow("quiet", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);`);
    assert.strictEqual(reading.graphs.length, 1);
    assert.isFalse(witness in globalThis);
  }),
);
