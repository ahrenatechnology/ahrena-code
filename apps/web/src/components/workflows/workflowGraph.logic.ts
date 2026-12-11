import type { WorkflowGraph, WorkflowGraphGroup, WorkflowGraphNode } from "@t3tools/contracts";

/** One way out of a node: the condition as the source writes it, and where it leads. */
export interface GraphBranch {
  readonly condition: string | null;
  readonly target: WorkflowGraphNode;
}

export interface GraphNodeItem {
  readonly shape: "node";
  /** A flow edge leads here from the card before it, so a connector is drawn between them. */
  readonly joined: boolean;
  readonly node: WorkflowGraphNode;
  readonly branches: ReadonlyArray<GraphBranch>;
}

export interface GraphGroupItem {
  readonly shape: "group";
  readonly joined: boolean;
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

/**
 * Turns one graph into what the view draws: the nodes in source order, each listing its branch edges.
 * Two consecutive cards are joined only when a sequence or parallel edge leads from the first (or
 * any member of a group) to the second; a stop or a branch target is not led on from by position.
 */
export function layoutWorkflowGraph(graph: WorkflowGraph): GraphLayout {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const groups = new Map(graph.groups.map((group) => [group.id, group]));
  const entries = new Set(graph.entries);

  const itemOf = (node: WorkflowGraphNode): GraphNodeItem => ({
    shape: "node",
    joined: false,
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
    parent.items.push({ shape: "group", joined: false, group, items: created.items });
    return created;
  };

  for (const node of graph.nodes) {
    if (!entries.has(node.id)) into(node.group).items.push(itemOf(node));
  }
  const nodesOf = (item: GraphItem): ReadonlyArray<string> =>
    item.shape === "node" ? [item.node.id] : item.items.flatMap(nodesOf);
  const flows = new Set(
    graph.edges.flatMap((edge) =>
      edge.kind === "sequence" || edge.kind === "parallel" ? [`${edge.from}>${edge.to}`] : [],
    ),
  );
  const leads = (from: GraphItem, to: GraphItem) => {
    const targets = nodesOf(to);
    return nodesOf(from).some((id) => targets.some((target) => flows.has(`${id}>${target}`)));
  };
  const link = (items: ReadonlyArray<GraphItem>, before?: GraphItem): ReadonlyArray<GraphItem> =>
    items.map((item, index) => {
      const previous = index === 0 ? before : items[index - 1];
      const joined = previous !== undefined && leads(previous, item);
      return item.shape === "group"
        ? { ...item, joined, items: link(item.items) }
        : { ...item, joined };
    });

  const lastTrigger = triggers.at(-1);
  return {
    triggers: triggers.map((item, index) => ({
      ...item,
      joined: index > 0 && leads(triggers[index - 1]!, item),
    })),
    body: link(root.items, lastTrigger),
  };
}

/** One workflow of a file, at the version whose graph is drawn. */
export interface WorkflowRef {
  readonly workflow: string;
  readonly version: number;
}

const TAG = /^(.+)@(\d+)$/;

/**
 * The graphs a file shows, from its workflow tags (`name@version`, of the last version that loaded):
 * one per name at its newest version, where the name first appears. A tag that is not one is skipped.
 */
export function graphsOfFile(tags: ReadonlyArray<string>): ReadonlyArray<WorkflowRef> {
  const newest = new Map<string, number>();
  for (const tag of tags) {
    const match = TAG.exec(tag);
    if (match === null) continue;
    const [, workflow = "", digits = ""] = match;
    const version = Number(digits);
    if (version > (newest.get(workflow) ?? -1)) newest.set(workflow, version);
  }
  return [...newest].map(([workflow, version]) => ({ workflow, version }));
}

export type WorkflowGraphState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly graph: WorkflowGraph };

/**
 * What one workflow's section shows from its query. A graph already read stays on screen through a
 * failed refresh; only a section that never read one says why it could not.
 */
export function graphStateOf(query: {
  readonly data: WorkflowGraph | null;
  readonly error: string | null;
}): WorkflowGraphState {
  if (query.data !== null) return { status: "ready", graph: query.data };
  if (query.error !== null) return { status: "error", message: query.error };
  return { status: "loading" };
}
