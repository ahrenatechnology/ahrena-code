import {
  FRAMEWORK_AGENTS,
  type OrchestrationV2ThreadShell,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

import type { PendingSubagentRequest } from "./models.ts";
import { formatSubagentDisplayTitle } from "./subagentDisplay.ts";

/** The sidebar card's own status words, so a child reads like any other row. */
export type SubagentTreeStatus = "approval" | "input" | "working" | "waiting" | "failed" | "done";

export interface SubagentTreeRow {
  readonly key: string;
  /** Null when the parent reports work with no child thread yet, such as a workflow run. */
  readonly threadId: ThreadId | null;
  readonly title: string;
  readonly agentId: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly status: SubagentTreeStatus;
  /** When the current run started while working, else when the child last finished. */
  readonly since: string | null;
}

type ParentShell = Pick<
  OrchestrationV2ThreadShell,
  "latestUserAuthoredMessageAt" | "latestUserMessageAt" | "pendingBackgroundTasks"
>;

type ChildShell = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "title"
  | "providerInstanceId"
  | "agentSelection"
  | "activityRunStatus"
  | "activityRunStartedAt"
  | "status"
  | "blockedOnThreadWait"
  | "pendingBackgroundTasks"
  | "latestRunId"
  | "latestRunCompletedAt"
  | "createdAt"
>;

const toIso = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.formatIso(value);

/** The child's framework agent, from its selection or an "Agent: title" prefix, and its title. */
export function splitAgentTitle(
  raw: string,
  agentId: string | null,
): { readonly title: string; readonly agentId: string | null } {
  const title = formatSubagentDisplayTitle(raw);
  const match = /^\s*(\p{L}+)\s*[:·]\s*(.+)$/u.exec(title);
  const named = match?.[1]?.toLowerCase();
  if (agentId !== null) {
    const name =
      FRAMEWORK_AGENTS.find((candidate) => candidate.id === agentId)?.name ??
      agentId.slice(agentId.lastIndexOf(":") + 1).toLowerCase();
    return { title: match && named === name ? match[2]! : title, agentId };
  }
  const agent = FRAMEWORK_AGENTS.find((candidate) => candidate.name === named);
  return agent && match ? { title: match[2]!, agentId: agent.id } : { title, agentId: null };
}

/** The framework agent an id names, with the capitalised name a row shows for it. */
export function frameworkAgentOf(
  agentId: string | null,
): { readonly name: string; readonly label: string } | null {
  const agent = FRAMEWORK_AGENTS.find((candidate) => candidate.id === agentId);
  return agent
    ? { name: agent.name, label: agent.name[0]!.toUpperCase() + agent.name.slice(1) }
    : null;
}

const holdsWork = (child: ChildShell) =>
  backgroundWorkHoldsCompletion(child.pendingBackgroundTasks ?? []);

// Mirrors the child's own card (shellRuntime and resolveThreadListStatus), in the card's words,
// except that a stopped run reads failed: done would say it answered.
function childStatus(
  child: ChildShell,
  request: PendingSubagentRequest | null,
  listedByParent: boolean,
): SubagentTreeStatus {
  if (request !== null) return request === "user_input" ? "input" : "approval";
  // Work it will wake for parks the child at waiting, unless its run failed.
  if (holdsWork(child) && child.status !== "failed") return "waiting";
  // Older servers omit the activity run; fall back to the latest run's status.
  const active =
    child.activityRunStatus !== undefined
      ? child.activityRunStatus !== null || child.status === "queued"
      : child.status === "queued" ||
        child.status === "preparing" ||
        child.status === "starting" ||
        child.status === "running" ||
        child.status === "waiting";
  if (active) {
    const running = (child.activityRunStatus ?? child.status) === "running";
    return running && child.blockedOnThreadWait === true ? "waiting" : "working";
  }
  // A provider-native subagent has no runs of its own; only its parent's task list shows it live.
  if (listedByParent && child.latestRunId === null) return "working";
  return child.status === "failed" || child.status === "interrupted" || child.status === "cancelled"
    ? "failed"
    : "done";
}

/**
 * A parent's subagent children for its sidebar row, in launch order. Children at work or waiting
 * on the user always show; finished ones only when they finished after the user's latest message,
 * so the tree shows the current request rather than the thread's whole history.
 */
export function deriveSubagentTreeRows<Child extends ChildShell>(
  parent: ParentShell,
  children: ReadonlyArray<Child>,
  requestOf: (child: Child) => PendingSubagentRequest | null,
): ReadonlyArray<SubagentTreeRow> {
  const requestAt = parent.latestUserAuthoredMessageAt ?? parent.latestUserMessageAt ?? null;
  const parentTasks = (parent.pendingBackgroundTasks ?? []).flatMap((task) =>
    task.kind === "subagent" ? [task] : [],
  );
  const listedIds = new Set(parentTasks.map((task) => task.childThreadId));
  const rows: Array<SubagentTreeRow & { readonly order: number }> = [];
  for (const child of children) {
    const status = childStatus(child, requestOf(child), listedIds.has(child.id));
    const completedAt = child.latestRunCompletedAt ?? null;
    // A failed child with work it will wake for is still in play.
    if (
      (status === "done" || status === "failed") &&
      !holdsWork(child) &&
      (requestAt === null ||
        completedAt === null ||
        DateTime.toEpochMillis(completedAt) < DateTime.toEpochMillis(requestAt))
    )
      continue;
    rows.push({
      key: child.id,
      threadId: child.id,
      ...splitAgentTitle(child.title, child.agentSelection?.id ?? null),
      providerInstanceId: child.providerInstanceId,
      status,
      since: status === "working" ? toIso(child.activityRunStartedAt ?? null) : toIso(completedAt),
      order: DateTime.toEpochMillis(child.createdAt),
    });
  }
  // Servers omit idle child shells, and a running provider-native subagent looks idle on its own.
  const shownIds = new Set(children.map((child) => child.id));
  parentTasks.forEach((task, index) => {
    if (task.childThreadId !== undefined && shownIds.has(task.childThreadId)) return;
    rows.push({
      key: task.childThreadId ?? task.taskId,
      threadId: task.childThreadId ?? null,
      ...splitAgentTitle(task.description ?? task.taskId, null),
      providerInstanceId: task.providerInstanceId ?? null,
      status: "working",
      since: null,
      order: Number.MAX_SAFE_INTEGER - parentTasks.length + index,
    });
  });
  return rows
    .sort((left, right) => left.order - right.order)
    .map(({ order: _order, ...row }) => row);
}

const FINISHED_AGENT_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "error",
  "cancelled",
  "interrupted",
  "idle",
  // The sidebar tree's word for a completed or idle child.
  "done",
]);

/** Whether a subagent sits under "Previous agents": its run ended or it is idle. */
export const isFinishedAgentStatus = (status: string | null | undefined) =>
  FINISHED_AGENT_STATUSES.has(status ?? "");

/** A row's children still in play, and the finished ones a "Previous agents" line folds. */
export function splitSubagentTreeRows(rows: ReadonlyArray<SubagentTreeRow>): {
  readonly active: ReadonlyArray<SubagentTreeRow>;
  readonly previous: ReadonlyArray<SubagentTreeRow>;
} {
  const active: Array<SubagentTreeRow> = [];
  const previous: Array<SubagentTreeRow> = [];
  for (const row of rows) (isFinishedAgentStatus(row.status) ? previous : active).push(row);
  return { active, previous };
}

export function subagentTreeRowsEqual(
  left: ReadonlyArray<SubagentTreeRow>,
  right: ReadonlyArray<SubagentTreeRow>,
): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        row.key === other.key &&
        row.threadId === other.threadId &&
        row.title === other.title &&
        row.agentId === other.agentId &&
        row.providerInstanceId === other.providerInstanceId &&
        row.status === other.status &&
        row.since === other.since
      );
    })
  );
}
