import type { WorkflowGraph, WorkflowGraphNode } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  graphsOfFile,
  graphStateOf,
  layoutWorkflowGraph,
  type GraphItem,
} from "./workflowGraph.logic";

const node = (
  id: string,
  kind: WorkflowGraphNode["kind"],
  rest: Partial<WorkflowGraphNode> = {},
): WorkflowGraphNode => ({ id, kind, label: rest.name ?? id, ...rest });

const graphOf = (parts: Partial<WorkflowGraph>): WorkflowGraph => ({
  workflow: "daily",
  version: 1,
  entries: [],
  nodes: [],
  edges: [],
  groups: [],
  gaps: [],
  ...parts,
});

const outline = (items: ReadonlyArray<GraphItem>): ReadonlyArray<unknown> =>
  items.map((item) =>
    item.shape === "group"
      ? { group: item.group.id, items: outline(item.items) }
      : item.branches.length === 0
        ? item.node.id
        : { node: item.node.id, to: item.branches.map((b) => [b.condition, b.target.id]) },
  );

const joinedIds = (items: ReadonlyArray<GraphItem>): ReadonlyArray<string> =>
  items.flatMap((item) =>
    item.joined ? [item.shape === "group" ? item.group.id : item.node.id] : [],
  );

describe("layoutWorkflowGraph", () => {
  it("#127/AC-2 draws the triggers first, each with the words the server gave", () => {
    const layout = layoutWorkflowGraph(
      graphOf({
        entries: ["t1", "t2"],
        nodes: [
          node("n3", "agent", { name: "triage" }),
          node("t1", "trigger", { label: "daily at 09:00" }),
          node("t2", "trigger", { label: "webhook deploys" }),
        ],
      }),
    );
    expect(layout.triggers.map((item) => item.node.label)).toEqual([
      "daily at 09:00",
      "webhook deploys",
    ]);
    expect(outline(layout.body)).toEqual(["n3"]);
  });

  it("#127/AC-3 draws every step, agent, ask, wait, sleep and invoke once, with its name and kind", () => {
    const kinds = ["step", "agent", "ask", "wait", "sleep", "invoke"] as const;
    const layout = layoutWorkflowGraph(
      graphOf({
        nodes: kinds.map((kind, index) => node(`n${index}`, kind, { name: `${kind}-a` })),
      }),
    );
    expect(
      layout.body.map((item) => (item.shape === "node" ? [item.node.kind, item.node.name] : null)),
    ).toEqual(kinds.map((kind) => [kind, `${kind}-a`]));
  });

  it("#127/AC-4 an ask with two branches, one to a stop, lists one outgoing branch per path", () => {
    const layout = layoutWorkflowGraph(
      graphOf({
        nodes: [
          node("n1", "ask", { name: "approve" }),
          node("n2", "stop", { label: "not approved" }),
          node("n3", "step", { name: "ship" }),
        ],
        edges: [
          { from: "n1", to: "n2", kind: "branch", condition: "answer.choice === 'no'" },
          { from: "n1", to: "n3", kind: "branch", condition: "else" },
          { from: "n1", to: "n2", kind: "sequence" },
        ],
      }),
    );
    expect(outline(layout.body)).toEqual([
      {
        node: "n1",
        to: [
          ["answer.choice === 'no'", "n2"],
          ["else", "n3"],
        ],
      },
      "n2",
      "n3",
    ]);
  });

  it("#127/AC-4 draws no connector after a stop or into a branch target: only a sequence edge links two cards", () => {
    const layout = layoutWorkflowGraph(
      graphOf({
        nodes: [
          node("n1", "step", { name: "prepare" }),
          node("n2", "ask", { name: "approve" }),
          node("n3", "stop", { label: "not approved" }),
          node("n4", "agent", { name: "fix-them" }),
        ],
        edges: [
          { from: "n1", to: "n2", kind: "sequence" },
          { from: "n2", to: "n3", kind: "branch", condition: "answer.choice === 'no'" },
          { from: "n2", to: "n4", kind: "branch", condition: "else" },
        ],
      }),
    );
    expect(joinedIds(layout.body)).toEqual(["n2"]);
  });

  it("#127/AC-4 draws a connector from a trigger to the first card it leads to, and none between triggers", () => {
    const layout = layoutWorkflowGraph(
      graphOf({
        entries: ["t1", "t2"],
        nodes: [
          node("t1", "trigger", { label: "daily" }),
          node("t2", "trigger", { label: "webhook" }),
          node("n3", "step", { name: "go" }),
        ],
        edges: [
          { from: "t1", to: "n3", kind: "sequence" },
          { from: "t2", to: "n3", kind: "sequence" },
        ],
      }),
    );
    expect(joinedIds(layout.triggers)).toEqual([]);
    expect(joinedIds(layout.body)).toEqual(["n3"]);
  });

  it("#127/AC-4 joins a group to the card before it and the card after it when a sequence or parallel edge enters and leaves its members", () => {
    const layout = layoutWorkflowGraph(
      graphOf({
        nodes: [
          node("n1", "step", { name: "prepare" }),
          node("n2", "agent", { name: "a", group: "g1" }),
          node("n3", "agent", { name: "b", group: "g1" }),
          node("n4", "step", { name: "after" }),
        ],
        groups: [{ id: "g1", kind: "parallel", label: "all", line: 3 }],
        edges: [
          { from: "n1", to: "n2", kind: "parallel" },
          { from: "n1", to: "n3", kind: "parallel" },
          { from: "n2", to: "n4", kind: "sequence" },
          { from: "n3", to: "n4", kind: "sequence" },
        ],
      }),
    );
    expect(joinedIds(layout.body)).toEqual(["g1", "n4"]);
    const group = layout.body[1];
    expect(group?.shape === "group" ? joinedIds(group.items) : null).toEqual([]);
  });

  it("#127/AC-3 a step named at run time is one repeated group, nested groups stay nested", () => {
    const layout = layoutWorkflowGraph(
      graphOf({
        nodes: [
          node("n1", "step", { name: "prepare" }),
          node("n2", "step", { pattern: "check-{}", label: "check-{}", group: "g1" }),
          node("n3", "agent", { name: "inner", group: "g2" }),
          node("n4", "step", { name: "after" }),
        ],
        groups: [
          { id: "g1", kind: "repeat", label: "items", line: 4 },
          { id: "g2", kind: "parallel", label: "all", line: 5, parent: "g1" },
        ],
      }),
    );
    expect(outline(layout.body)).toEqual([
      "n1",
      { group: "g1", items: ["n2", { group: "g2", items: ["n3"] }] },
      "n4",
    ]);
  });
});

describe("graphsOfFile", () => {
  it("#127/AC-7 lists one graph per workflow of the file, in the order the file lists them", () => {
    expect(graphsOfFile(["release@2", "triage@1", "daily@3"])).toEqual([
      { workflow: "release", version: 2 },
      { workflow: "triage", version: 1 },
      { workflow: "daily", version: 3 },
    ]);
  });

  it("#127/AC-7 keeps only the newest version of a name, where the name first appears", () => {
    expect(graphsOfFile(["release@1", "triage@1", "release@3", "release@2"])).toEqual([
      { workflow: "release", version: 3 },
      { workflow: "triage", version: 1 },
    ]);
  });

  it("#127/AC-6 skips a tag that is not name@version and draws the rest", () => {
    expect(graphsOfFile(["broken", "@2", "daily@x", "daily@1", "name@"])).toEqual([
      { workflow: "daily", version: 1 },
    ]);
  });

  it("#127/AC-6 reads a name that holds an @ up to the last one", () => {
    expect(graphsOfFile(["team@acme@4"])).toEqual([{ workflow: "team@acme", version: 4 }]);
  });

  it("#127/AC-6 lists nothing for a file whose last good version defines no workflows", () => {
    expect(graphsOfFile([])).toEqual([]);
  });
});

describe("graphStateOf", () => {
  it("#127/AC-1 waits while nothing is read and nothing has failed", () => {
    expect(graphStateOf({ data: null, error: null })).toEqual({ status: "loading" });
  });

  it("#127/AC-1 draws what was read", () => {
    const graph = graphOf({});
    expect(graphStateOf({ data: graph, error: null })).toEqual({ status: "ready", graph });
  });

  it("#127/AC-1 says why a graph could not be read when none ever was", () => {
    expect(graphStateOf({ data: null, error: "no such workflow" })).toEqual({
      status: "error",
      message: "no such workflow",
    });
  });

  it("#127/AC-6 keeps the graph already read through a failed refresh", () => {
    const graph = graphOf({});
    expect(graphStateOf({ data: graph, error: "connection dropped" })).toEqual({
      status: "ready",
      graph,
    });
  });
});
