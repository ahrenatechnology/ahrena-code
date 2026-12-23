import { assert, it } from "@effect/vitest";

import { drawGraph } from "./drawing.ts";

const edgesOf = (graph: ReturnType<typeof drawGraph>) => {
  const names = new Map(graph.nodes.map((node) => [node.id, node.label]));
  return graph.edges.map((edge) => [
    names.get(edge.from),
    edge.kind,
    edge.condition ?? "",
    names.get(edge.to),
  ]);
};

it("#656/AC-2 a branch that stops the run leaves the other one as the way on", () => {
  const graph = drawGraph("w", [
    { when: "refused", steps: [{ kind: "stop", name: "Stopped" }] },
    { kind: "agent", name: "{}/build" },
  ]);
  assert.deepStrictEqual(edgesOf(graph), [
    ["started by hand", "branch", "refused", "Stopped"],
    ["started by hand", "branch", "senão", "{}/build"],
  ]);
  const [, , build] = graph.nodes;
  assert.deepStrictEqual([build?.pattern, build?.name], ["{}/build", undefined]);
});

it("#656/AC-2 a loop leads back to its first step, and is left only by its exit", () => {
  const graph = drawGraph("w", [
    {
      repeat: "rounds",
      steps: [
        { kind: "agent", name: "check" },
        { leave: "passed" },
        { kind: "agent", name: "fix" },
      ],
    },
    { kind: "agent", name: "open" },
  ]);
  assert.deepStrictEqual(edgesOf(graph), [
    ["started by hand", "sequence", "", "check"],
    ["check", "branch", "senão", "fix"],
    ["fix", "repeat", "", "check"],
    ["fix", "sequence", "", "open"],
    ["check", "branch", "passed", "open"],
  ]);
  assert.deepStrictEqual(
    graph.nodes.map((node) => node.group),
    [undefined, "g1", "g1", undefined],
  );
});
