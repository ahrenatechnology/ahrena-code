import { createFileRoute } from "@tanstack/react-router";

import { PlannerPlaceholderPage } from "../components/planner/PlannerPlaceholderPage";
import { resolvePlannerSection } from "../components/planner/plannerSections";

function PlannerSectionRoute() {
  const { section } = Route.useParams();
  return <PlannerPlaceholderPage section={resolvePlannerSection(section)} />;
}

export const Route = createFileRoute("/_chat/planner/$section")({
  component: PlannerSectionRoute,
});
