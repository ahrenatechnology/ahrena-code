import {
  BotIcon,
  BrainIcon,
  MapIcon,
  MessagesSquareIcon,
  PenToolIcon,
  TargetIcon,
  WorkflowIcon,
} from "lucide-react";
import { msg } from "gt-react";
import type { ComponentType } from "react";

export type PlannerSectionId =
  | "initiatives"
  | "pipeline"
  | "roadmap"
  | "brain"
  | "agents"
  | "canvas"
  | "agent-chat";

export interface PlannerSection {
  readonly id: PlannerSectionId;
  readonly label: string;
  readonly description: string;
  readonly Icon: ComponentType<{ className?: string }>;
}

export const PLANNER_SECTIONS = [
  {
    id: "initiatives",
    label: msg("Initiatives"),
    description: msg("Group the work into initiatives and follow each one's progress."),
    Icon: TargetIcon,
  },
  {
    id: "pipeline",
    label: msg("Pipeline"),
    description: msg("See each piece of work move from idea to delivery."),
    Icon: WorkflowIcon,
  },
  {
    id: "roadmap",
    label: msg("Roadmap"),
    description: msg("Plan what comes next, in order and over time."),
    Icon: MapIcon,
  },
  {
    id: "brain",
    label: msg("Brain"),
    description: msg("Keep the project's knowledge and decisions in one place."),
    Icon: BrainIcon,
  },
  {
    id: "agents",
    label: msg("Agents"),
    description: msg("Set up the agents that work on your projects."),
    Icon: BotIcon,
  },
  {
    id: "canvas",
    label: msg("Canvas"),
    description: msg("Sketch ideas and plans on a free-form board."),
    Icon: PenToolIcon,
  },
  {
    id: "agent-chat",
    label: msg("Chat with agents"),
    description: msg("Talk with your agents about the work, outside a thread."),
    Icon: MessagesSquareIcon,
  },
] as const satisfies ReadonlyArray<PlannerSection>;

export function resolvePlannerSection(id: string): PlannerSection {
  return PLANNER_SECTIONS.find((section) => section.id === id) ?? PLANNER_SECTIONS[0];
}
