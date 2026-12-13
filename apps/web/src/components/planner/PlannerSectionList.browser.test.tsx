import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { PlannerSectionList } from "./PlannerSectionList";
import { PLANNER_SECTIONS } from "./plannerSections";

const SECTION_NAMES = [
  "Iniciativas",
  "Pipeline",
  "Roadmap",
  "Brain",
  "Agentes",
  "Canvas",
  "Conversa com agentes",
];

describe("PlannerSectionList (#103)", () => {
  it("AC-2: the section list holds the seven sections in order and marks the open one", async () => {
    await using screen = await render(
      <SidebarProvider>
        <PlannerSectionList activeSection="roadmap" />
      </SidebarProvider>,
      { locale: "pt-BR", router: "/planner/roadmap" },
    );

    const links = screen.container.querySelectorAll("a");
    expect([...links].map((link) => link.textContent?.trim())).toEqual(SECTION_NAMES);
    expect(
      [...links].map((link) => link.getAttribute("href")),
      "each section links to its route",
    ).toEqual(PLANNER_SECTIONS.map((section) => `/planner/${section.id}`));
    await expect
      .element(screen.getByRole("link", { name: "Roadmap", exact: true }))
      .toHaveAttribute("aria-current", "page");
    expect(screen.container.querySelectorAll("[aria-current]")).toHaveLength(1);
  });
});
