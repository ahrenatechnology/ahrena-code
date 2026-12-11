import type { WorkflowGraph, WorkflowGraphGroup, WorkflowGraphNode } from "@t3tools/contracts";

/** One way out of a node: the condition as the source writes it, and where it leads. */
export interface GraphBranch {
  readonly condition: string | null;
  readonly target: WorkflowGraphNode;
}

export interface GraphNodeItem {
  readonly shape: "node";
  readonly node: WorkflowGraphNode;
  readonly branches: ReadonlyArray<GraphBranch>;
}

export interface GraphGroupItem {
  readonly shape: "group";
  readonly group: WorkflowGraphGroup;
  readonly items: ReadonlyArray<GraphItem>;
}

export type GraphItem = GraphNodeItem | GraphGroupItem;

/** What the view draws: the triggers, then everything else in the order the source wrote it. */
export interface GraphLayout {
  readonly triggers: ReadonlyArray<GraphNodeItem>;
  readonly body: ReadonlyArray<GraphItem>;
}

interface Container {
  readonly items: Array<GraphItem>;
  readonly groups: Map<string, Container>;
}

const container = (): Container => ({ items: [], groups: new Map() });

/** Turns one graph into what the view draws. Only branch edges are listed on a node: the order of the nodes is the flow. */
export function layoutWorkflowGraph(graph: WorkflowGraph): GraphLayout {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const groups = new Map(graph.groups.map((group) => [group.id, group]));
  const entries = new Set(graph.entries);

  const itemOf = (node: WorkflowGraphNode): GraphNodeItem => ({
    shape: "node",
    node,
    branches: graph.edges.flatMap((edge) => {
      const target = nodes.get(edge.to);
      return edge.from === node.id && edge.kind === "branch" && target !== undefined
        ? [{ condition: edge.condition ?? null, target }]
        : [];
    }),
  });

  const triggers = graph.entries.flatMap((id) => {
    const node = nodes.get(id);
    return node === undefined ? [] : [itemOf(node)];
  });

  const root = container();
  const into = (groupId: string | undefined): Container => {
    const group = groupId === undefined ? undefined : groups.get(groupId);
    if (groupId === undefined || group === undefined) return root;
    const parent = into(group.parent);
    const known = parent.groups.get(groupId);
    if (known !== undefined) return known;
    const created = container();
    parent.groups.set(groupId, created);
    parent.items.push({ shape: "group", group, items: created.items });
    return created;
  };

  for (const node of graph.nodes) {
    if (!entries.has(node.id)) into(node.group).items.push(itemOf(node));
  }
  return { triggers, body: root.items };
}
