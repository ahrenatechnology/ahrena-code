import type {
  WorkflowDefinitionProblem,
  WorkflowGraph,
  WorkflowGraphGroup,
  WorkflowGraphNode,
} from "@t3tools/contracts";
import { Fragment, type ReactNode } from "react";
import { msg, T, useGT, useMessages, Var } from "gt-react";

import { cn } from "~/lib/utils";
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
  trigger: msg("Trigger"),
  step: msg("Step"),
  agent: msg("Agent"),
  ask: msg("Ask"),
  wait: msg("Wait"),
  sleep: msg("Sleep"),
  queue: msg("Queue"),
  invoke: msg("Invoke"),
  pullRequestWait: msg("Pull request wait"),
  opaque: msg("Not visible"),
  stop: msg("Stop"),
  skip: msg("Skip"),
  end: msg("End"),
} satisfies Record<WorkflowGraphNode["kind"], string>;

const nameOf = (node: WorkflowGraphNode) => node.name ?? node.pattern ?? node.label;

function Mark({ children }: { readonly children: string }) {
  return (
    <span className="rounded-sm border px-1 text-3xs text-muted-foreground uppercase">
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
        "relative rounded-lg border bg-card px-3 py-2 text-sm not-first:before:absolute not-first:before:-top-3 not-first:before:left-4 not-first:before:h-3 not-first:before:w-px not-first:before:bg-border",
        node.kind === "opaque" && "border-dashed",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{m(KIND_LABELS[node.kind])}</span>
        <span className="font-mono">{nameOf(node)}</span>
        {node.try ? <Mark>{gt`try`}</Mark> : null}
        {node.cleanup ? <Mark>{gt`on end`}</Mark> : null}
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
  if (group.kind === "parallel") return <T>parallel</T>;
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
    <li className="relative rounded-lg border border-dashed p-2 not-first:before:absolute not-first:before:-top-3 not-first:before:left-4 not-first:before:h-3 not-first:before:w-px not-first:before:bg-border">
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
    <div className="text-xs text-muted-foreground">
      <p className="font-medium">
        <T>What the reading could not see</T>
      </p>
      <ul className="mt-1 space-y-1">
        {gaps.map((gap) => (
          <li key={`${gap.line}:${gap.message}`} className="whitespace-pre-wrap">
            {gap.line === undefined ? null : (
              <span className="font-mono text-foreground">
                <T>
                  Line <Var>{gap.line}</Var>:
                </T>{" "}
              </span>
            )}
            {gap.message}
          </li>
        ))}
      </ul>
    </div>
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

export function Section({ section }: { readonly section: WorkflowGraphSection }) {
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

/** The workflows of one definitions file drawn read-only, top to bottom. It holds no state and no way to change a graph. */
export function WorkflowGraphView({
  sections,
  renderSection,
  problems,
}: {
  readonly sections: ReadonlyArray<WorkflowRef>;
  /** Draws one workflow's section; the view stays free of where the graphs come from. */
  readonly renderSection: (ref: WorkflowRef) => ReactNode;
  /** Why the file on disk does not load; the graphs are then those of its last version that did. */
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
}) {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4">
      {problems.length === 0 ? null : (
        <div role="alert" className="rounded-lg border bg-destructive/4 px-3 py-2 text-xs">
          <p className="font-medium text-destructive-foreground">
            <T>The file on disk does not load. This is the graph of the last version that did.</T>
          </p>
          <ul className="mt-1 space-y-1 text-muted-foreground">
            {problems.map((problem) => (
              <li key={`${problem.line}:${problem.message}`} className="whitespace-pre-wrap">
                {problem.line === undefined ? null : (
                  <span className="font-mono text-foreground">
                    <T>
                      Line <Var>{problem.line}</Var>:
                    </T>{" "}
                  </span>
                )}
                {problem.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {sections.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>
            There is no graph to show: no version of this file has loaded, or it defines no
            workflows.
          </T>
        </p>
      ) : (
        sections.map((ref) => (
          <Fragment key={`${ref.workflow}@${ref.version}`}>{renderSection(ref)}</Fragment>
        ))
      )}
    </div>
  );
}
