import type { WorkflowGraph, WorkflowGraphGroup, WorkflowGraphNode } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";

import { cn } from "~/lib/utils";
import { WorkflowProblemList } from "./WorkflowProblemList";
import {
  layoutWorkflowGraph,
  type GraphGroupItem,
  type GraphItem,
  type GraphNodeItem,
  type WorkflowGraphState,
  type WorkflowRef,
} from "./workflowGraph.logic";

/** One workflow of the open file, newest version of its name, with what its section shows. */
export interface WorkflowGraphSection extends WorkflowRef {
  readonly state: WorkflowGraphState;
}

const KIND_LABELS = {
  trigger: msg({ context: "kind of node in a workflow graph" })`Trigger`,
  step: msg({ context: "kind of node in a workflow graph" })`Step`,
  agent: msg({ context: "kind of node in a workflow graph" })`Agent`,
  ask: msg({ context: "kind of node in a workflow graph" })`Ask`,
  wait: msg({ context: "kind of node in a workflow graph" })`Wait`,
  sleep: msg({ context: "kind of node in a workflow graph" })`Sleep`,
  queue: msg({ context: "kind of node in a workflow graph" })`Queue`,
  invoke: msg({ context: "kind of node in a workflow graph" })`Invoke`,
  pullRequestWait: msg({ context: "kind of node in a workflow graph" })`Pull request wait`,
  opaque: msg({ context: "kind of node in a workflow graph" })`Not visible`,
  stop: msg({ context: "kind of node in a workflow graph" })`Stop`,
  skip: msg({ context: "kind of node in a workflow graph" })`Skip`,
  end: msg({ context: "kind of node in a workflow graph" })`End`,
} satisfies Record<WorkflowGraphNode["kind"], string | Msg>;

const JOINED =
  "before:absolute before:-top-3 before:left-4 before:h-3 before:w-px before:bg-border";

const nameOf = (node: WorkflowGraphNode) => node.name ?? node.pattern ?? node.label;

/** The label the server gives the trigger of a workflow that lists none. */
const MANUAL_TRIGGER = "started by hand";

function Mark({ children, className }: { readonly children: string; readonly className?: string }) {
  return (
    <span
      className={cn("rounded-sm border px-1 text-3xs text-muted-foreground uppercase", className)}
    >
      {children}
    </span>
  );
}

function NodeCard({ item }: { readonly item: GraphNodeItem }) {
  const gt = useGT();
  const m = useMessages();
  const { node, branches } = item;
  return (
    <li
      className={cn(
        "relative rounded-lg border bg-card px-3 py-2 text-sm",
        item.joined && JOINED,
        node.kind === "opaque" && "border-dashed",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{m(KIND_LABELS[node.kind])}</span>
        <span className="font-mono">
          {node.kind === "trigger" && node.label === MANUAL_TRIGGER
            ? gt({
                context: "what starts a workflow run: a person, not a schedule or event",
              })`started by hand`
            : nameOf(node)}
        </span>
        {node.try ? <Mark className="font-mono normal-case">try</Mark> : null}
        {node.cleanup ? (
          <Mark>{gt({
            context: "mark on a workflow graph node that runs however the run ends",
          })`on end`}</Mark>
        ) : null}
      </div>
      {node.invokes === undefined ? null : (
        <p className="mt-1 text-xs text-muted-foreground">
          <T>
            Starts <Var>{node.invokes}</Var>
          </T>
        </p>
      )}
      {node.pool === undefined ? null : (
        <p className="mt-1 text-xs text-muted-foreground">
          <T>
            Waits for a place in <Var>{node.pool}</Var>
          </T>
        </p>
      )}
      {branches.length === 0 ? null : (
        <ul className="mt-2 space-y-1 border-l pl-3 text-xs">
          {branches.map((branch) => (
            <li key={`${branch.condition}:${branch.target.id}`}>
              {branch.condition === null ? null : (
                <span className="font-mono text-foreground">{branch.condition}</span>
              )}{" "}
              <span className="text-muted-foreground">
                <span aria-hidden>→</span> {nameOf(branch.target)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function GroupTitle({ group }: { readonly group: WorkflowGraphGroup }) {
  if (group.kind === "parallel") {
    return <T context="heading of a group of workflow steps that run at the same time">parallel</T>;
  }
  if (group.kind === "pool") {
    return (
      <T>
        pool <Var>{group.label}</Var>
      </T>
    );
  }
  return group.parallel === true ? (
    <T>
      repeat <Var>{group.label}</Var>, rounds run at once
    </T>
  ) : (
    <T>
      repeat <Var>{group.label}</Var>
    </T>
  );
}

function GroupFrame({ item }: { readonly item: GraphGroupItem }) {
  return (
    <li className={cn("relative rounded-lg border border-dashed p-2", item.joined && JOINED)}>
      <p className="mb-2 font-mono text-xs text-muted-foreground">
        <GroupTitle group={item.group} />
      </p>
      <Items items={item.items} />
    </li>
  );
}

function Items({ items }: { readonly items: ReadonlyArray<GraphItem> }) {
  return (
    <ol className="flex flex-col gap-3">
      {items.map((item) =>
        item.shape === "group" ? (
          <GroupFrame key={item.group.id} item={item} />
        ) : (
          <NodeCard key={item.node.id} item={item} />
        ),
      )}
    </ol>
  );
}

function Gaps({ gaps }: { readonly gaps: WorkflowGraph["gaps"] }) {
  if (gaps.length === 0) return null;
  return (
    <WorkflowProblemList
      tone="muted"
      title={<T>What the reading could not see</T>}
      problems={gaps}
    />
  );
}

function SectionBody({ state }: { readonly state: WorkflowGraphState }) {
  if (state.status === "loading") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        <T>Loading the graph…</T>
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <div role="alert" className="rounded-lg border bg-destructive/4 px-3 py-2 text-xs">
        <p className="font-medium text-destructive-foreground">
          <T>This graph could not be read</T>
        </p>
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{state.message}</p>
      </div>
    );
  }
  const layout = layoutWorkflowGraph(state.graph);
  return (
    <div className="space-y-3">
      <Gaps gaps={state.graph.gaps} />
      <Items items={[...layout.triggers, ...layout.body]} />
    </div>
  );
}

export function Section({ section }: { readonly section: WorkflowGraphSection }): ReactNode {
  return (
    <section className="space-y-3">
      <h2 className="flex items-baseline gap-2">
        <span className="font-mono text-sm font-medium">{section.workflow}</span>
        <span className="text-xs text-muted-foreground">
          <T>
            version <Var>{section.version}</Var>
          </T>
        </span>
      </h2>
      <SectionBody state={section.state} />
    </section>
  );
}

/** The workflows of one definitions file drawn read-only, top to bottom. */
export function WorkflowGraphView({
  empty,
  children,
}: {
  /** The file's last good version defines no workflows. */
  readonly empty: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4">
      {empty ? (
        <p className="text-sm text-muted-foreground">
          <T>
            There is no graph to show: no version of this file has loaded, or it defines no
            workflows.
          </T>
        </p>
      ) : (
        children
      )}
    </div>
  );
}
