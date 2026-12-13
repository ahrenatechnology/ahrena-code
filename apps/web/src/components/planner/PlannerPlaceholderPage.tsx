import type { ReactElement } from "react";
import { T, useMessages } from "gt-react";

import { isElectron } from "../../env";
import { Badge } from "../ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import type { PlannerSection } from "./plannerSections";

export function PlannerPlaceholderPage({ section }: { section: PlannerSection }): ReactElement {
  const m = useMessages();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <span className="text-sm font-medium text-foreground md:text-muted-foreground/60">
            {m(section.label)}
          </span>
        </WorkspacePageHeader>

        <Empty className="flex-1">
          <div className="w-full max-w-lg px-8 py-12">
            <EmptyHeader className="max-w-none">
              <EmptyMedia variant="icon">
                <section.Icon />
              </EmptyMedia>
              <EmptyTitle>{m(section.label)}</EmptyTitle>
              <Badge className="mt-2" variant="secondary">
                <T>Coming soon</T>
              </Badge>
              <EmptyDescription>{m(section.description)}</EmptyDescription>
            </EmptyHeader>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
