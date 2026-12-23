// Draws a declared flow as the graph the app shows: the same nodes, edges and groups the reader
// gets out of a file's source, for a workflow that ships with no source to read.
import type {
  WorkflowGraph,
  WorkflowGraphEdge,
  WorkflowGraphGroup,
  WorkflowGraphNode,
} from "@t3tools/contracts";

/** A step of a run, by the name it is journaled as; `{}` stands for what only the run knows. */
interface Step {
  readonly kind: WorkflowGraphNode["kind"];
  readonly name: string;
}
interface Decision {
  readonly when: string;
  readonly steps: ReadonlyArray<Part>;
}
/** The way out of the loop it is in, taken when `leave` holds. */
interface Exit {
  readonly leave: string;
}
interface Loop {
  readonly repeat: string;
  readonly steps: ReadonlyArray<Part>;
  /** The rounds run at once. */
  readonly parallel?: boolean;
}
export type Part = Step | Decision | Exit | Loop;

/** A way out of a node that leads to whatever is drawn next. */
interface End {
  readonly from: string;
  readonly kind: WorkflowGraphEdge["kind"];
  readonly condition?: string;
}
type Ends = ReadonlyArray<End>;

const OTHERWISE = "senão";
const branched = (ends: Ends, condition: string): Ends =>
  ends.map(({ from }) => ({ from, kind: "branch", condition }));

class Drawing {
  readonly nodes: Array<WorkflowGraphNode> = [];
  readonly edges: Array<WorkflowGraphEdge> = [];
  readonly groups: Array<WorkflowGraphGroup> = [];
  private group: string | undefined;
  private exits: Array<End> = [];

  /** Draw `parts` after `ends`, and give the ways out of the last of them. */
  draw(parts: ReadonlyArray<Part>, ends: Ends): Ends {
    return parts.reduce((from, part) => {
      if ("repeat" in part) return this.loop(part, from);
      if ("when" in part) return this.decision(part, from);
      if ("leave" in part) {
        this.exits.push(...branched(from, part.leave));
        return branched(from, OTHERWISE);
      }
      return this.step(part, from);
    }, ends);
  }

  step({ kind, name }: Step, ends: Ends): Ends {
    const id = `n${this.nodes.length + 1}`;
    this.nodes.push({
      id,
      kind,
      label: name,
      ...(kind === "trigger" ? {} : name.includes("{}") ? { pattern: name } : { name }),
      ...(this.group === undefined ? {} : { group: this.group }),
    });
    this.edges.push(...ends.map((end) => ({ ...end, to: id })));
    return kind === "stop" ? [] : [{ from: id, kind: "sequence" }];
  }

  private decision({ when, steps }: Decision, ends: Ends): Ends {
    const taken = this.draw(steps, branched(ends, when));
    // A branch that never comes back leaves the other one as the only way on.
    return [...taken, ...(taken.length === 0 ? branched(ends, OTHERWISE) : ends)];
  }

  private loop({ repeat, steps, parallel }: Loop, ends: Ends): Ends {
    const outer = { group: this.group, exits: this.exits };
    const id = `g${this.groups.length + 1}`;
    const first = `n${this.nodes.length + 1}`;
    this.groups.push({
      id,
      kind: "repeat",
      label: repeat,
      // There is no file to point into.
      line: 0,
      ...(parallel ? { parallel } : {}),
      ...(outer.group === undefined ? {} : { parent: outer.group }),
    });
    this.group = id;
    this.exits = [];
    const last = this.draw(steps, ends);
    this.edges.push(...last.map(({ from }) => ({ from, to: first, kind: "repeat" }) as const));
    const out = [...last, ...this.exits];
    this.group = outer.group;
    this.exits = outer.exits;
    return out;
  }
}

/** The graph of a workflow that is started by hand and does `parts`. */
export const drawGraph = (workflow: string, parts: ReadonlyArray<Part>): WorkflowGraph => {
  const drawing = new Drawing();
  const [entry] = drawing.step({ kind: "trigger", name: "started by hand" }, []);
  const entries = entry === undefined ? [] : [entry.from];
  drawing.draw(parts, entry === undefined ? [] : [entry]);
  const { nodes, edges, groups } = drawing;
  return { workflow, version: 1, entries, nodes, edges, groups, gaps: [] };
};
