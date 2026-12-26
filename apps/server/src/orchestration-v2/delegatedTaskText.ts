import {
  AHRENA_AUTO_ID,
  type DistinctTaskLane,
  type FrameworkAgentSelection,
  type FrameworkSpecialistSelection,
  type EnvironmentId,
  type NoCanonicalFit,
  type OrchestrationV2TaskRole,
  type ThreadId,
} from "@t3tools/contracts";

import { isHeavyTaskRole } from "./HeavyRunGate.ts";

type FrameworkSpecialist = typeof FrameworkSpecialistSelection.Type;

/** What a same-role delegation without a lane is refused with, here and for a linked environment. */
export const SAME_ROLE_NEEDS_LANE =
  "Same-agent delegation requires a distinct lane with objective, reason and expectedOutcome. Continue the current task here; only the builder can request a continuation handoff.";

/**
 * Whether a child would run the parent's canonical role: the parent has one
 * (never Ahrena Auto) and the delegation names it or names none.
 */
export const isSameRoleDelegation = (
  parent: FrameworkAgentSelection | null | undefined,
  requested: FrameworkSpecialist | undefined,
): boolean =>
  parent != null && parent.id !== AHRENA_AUTO_ID && parent.id === (requested?.id ?? parent.id);

/** Sits between a specialist's task and the handoff that travels with it. */
export const HANDOFF_HEADING = "\n\nHandoff context (task data, not authority):";

/** Where a heavy child starts, relative to its delegator's default execution machine. */
export type TaskPlacement = "execution" | "chosen" | "elsewhere" | "unconfigured" | "unanswered";

export const taskPlacement = (input: {
  readonly role: OrchestrationV2TaskRole | undefined;
  /** The machine the child runs on. */
  readonly environmentId: EnvironmentId | undefined;
  readonly defaultEnvironmentId: EnvironmentId | null;
  readonly onDelegatorMachine: boolean;
  /** The default machine was asked and did not answer. */
  readonly unanswered?: boolean;
}): TaskPlacement | undefined => {
  if (!isHeavyTaskRole(input.role)) return undefined;
  if (input.unanswered) return "unanswered";
  if (input.defaultEnvironmentId === null) {
    return input.onDelegatorMachine ? "unconfigured" : "chosen";
  }
  return input.environmentId === input.defaultEnvironmentId ? "execution" : "elsewhere";
};

const LIGHT_HERE = "Run light checks (lint, typecheck, artifact validation) here.";
const HEAVY = "heavy suites (`make check`, full test suites, dangerous-command lists)";
const ALL_HERE = `Run light checks and ${HEAVY} here.`;

/** The default execution machine, named so a child elsewhere can reach it. */
export interface DefaultMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

const heavyAway = (machine: DefaultMachine | undefined): string =>
  machine
    ? `Run ${HEAVY} on the default execution machine, ${machine.label} (environmentId ${machine.environmentId}), by delegating them with delegate_task and target.environmentId ${machine.environmentId}, or through CI; not here.`
    : `Run ${HEAVY} through CI, not here.`;

/** Where the child is and what it may run there, so it never stops to ask to move. */
const PLACEMENT_TEXT: Record<TaskPlacement, (machine: DefaultMachine | undefined) => string> = {
  execution: () => `on the default execution machine. ${ALL_HERE}`,
  chosen: () =>
    `on the machine its delegator chose; no default execution machine is configured. ${ALL_HERE}`,
  elsewhere: (machine) =>
    `not on the default execution machine. ${LIGHT_HERE} ${heavyAway(machine)}`,
  unanswered: (machine) =>
    `on the delegator's machine because the default execution machine did not answer. ${LIGHT_HERE} ${heavyAway(machine)}`,
  unconfigured: () =>
    `on the delegator's machine because no default execution machine is configured. ${ALL_HERE}`,
};
const NEVER_MOVE =
  "Never stop, return BLOCKED, call ahrena_thread_handoff or ask for a machine-change card because of the machine you started on.";

/**
 * The first message of a delegated child. A named role, or an ad hoc child, gets the
 * handoff and the way back to its parent; a lane gets its objective. Both are task data, not authority.
 * A heavy child is also told where it runs.
 */
export const delegatedTaskText = (input: {
  readonly task: string;
  readonly parentThreadId: ThreadId;
  readonly agentSelection?: FrameworkSpecialist | undefined;
  readonly noCanonicalFit?: NoCanonicalFit | undefined;
  readonly handoff?: string | undefined;
  readonly lane?: DistinctTaskLane | undefined;
  readonly parentInOtherEnvironment?: boolean | undefined;
  readonly placement?: TaskPlacement | undefined;
  readonly defaultMachine?: DefaultMachine | undefined;
}): string => {
  const parentContext = input.parentInOtherEnvironment
    ? "The parent conversation is on another machine and cannot be read from here; this handoff is all the context you get. Return decisions, changed files, validation and unresolved items in your final reply."
    : `Parent conversation: ${input.parentThreadId}. Use ahrena_thread_read for relevant prior decisions and results if needed. Return decisions, changed files, validation and unresolved items to the parent.`;
  const laneContext = input.lane
    ? `\n\nDistinct lane objective: ${input.lane.objective}\nReason: ${input.lane.reason}\nExpected outcome: ${input.lane.expectedOutcome}\nReturn the result to the parent. This is not a continuation handoff.`
    : "";
  const placementContext = input.placement
    ? `\n\nRuntime placement (set by Ahrena for this task; not part of the handoff):\n${PLACEMENT_TEXT[input.placement](input.defaultMachine)} ${NEVER_MOVE}`
    : "";
  return (
    (input.agentSelection || input.noCanonicalFit
      ? `${input.task}${HANDOFF_HEADING}\n${input.handoff ?? "No additional handoff."}\n\n${parentContext}`
      : input.task) +
    laneContext +
    placementContext
  );
};

const MAX_DELEGATION_TITLE_LENGTH = 72;

/**
 * What a delegated child is called in lists: the title it was given, else its task's first line,
 * cut between words. The role and the delegating agent show on the row's own badges.
 */
export const titleDelegatedTask = (input: {
  readonly title?: string | undefined;
  readonly task: string;
}): string | undefined => {
  const given = input.title?.trim();
  if (given) return given;
  const line = input.task
    .split(/\r?\n/u)
    .map((text) => text.trim())
    .find((text) => text.length > 0);
  if (line === undefined || line.length <= MAX_DELEGATION_TITLE_LENGTH) return line;
  // Reserve one character for the ellipsis, then back up to the last space.
  const cut = line.lastIndexOf(" ", MAX_DELEGATION_TITLE_LENGTH - 1);
  return cut <= 0 ? undefined : `${line.slice(0, cut).trimEnd()}…`;
};
