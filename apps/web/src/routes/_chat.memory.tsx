import { createFileRoute } from "@tanstack/react-router";

import {
  MemoryWorkspace,
  parseMemorySection,
  type MemorySection,
} from "../components/MemoryWorkspace";

export const Route = createFileRoute("/_chat/memory")({
  validateSearch: (search: Record<string, unknown>): { section?: MemorySection } => {
    const section = parseMemorySection(search.section);
    return section ? { section } : {};
  },
  component: MemoryRoute,
});

function MemoryRoute() {
  const { section } = Route.useSearch();
  return <MemoryWorkspace initialSection={section} />;
}
