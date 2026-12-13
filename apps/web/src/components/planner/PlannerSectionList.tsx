import type { ReactElement } from "react";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { PLANNER_SECTIONS, type PlannerSectionId } from "./plannerSections";

export function PlannerSectionList({
  activeSection,
}: {
  activeSection: PlannerSectionId | null;
}): ReactElement {
  const m = useMessages();
  return (
    <SidebarMenu>
      {PLANNER_SECTIONS.map((section) => {
        const isActive = section.id === activeSection;
        return (
          <SidebarMenuItem key={section.id}>
            <SidebarMenuButton
              aria-current={isActive ? "page" : undefined}
              isActive={isActive}
              render={<Link to="/planner/$section" params={{ section: section.id }} />}
            >
              <section.Icon />
              <span className="truncate">{m(section.label)}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}
