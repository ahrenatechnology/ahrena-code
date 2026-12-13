import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { PlannerPlaceholderPage } from "./PlannerPlaceholderPage";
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
const SECTION_LINES = [
  "Agrupe o trabalho em iniciativas e acompanhe o andamento de cada uma.",
  "Veja cada trabalho avançar da ideia até a entrega.",
  "Planeje o que vem a seguir, em ordem e no tempo.",
  "Guarde o conhecimento e as decisões do projeto em um só lugar.",
  "Configure os agentes que trabalham nos seus projetos.",
  "Esboce ideias e planos em um quadro livre.",
  "Converse com seus agentes sobre o trabalho, fora de uma thread.",
];

describe("PlannerPlaceholderPage (#103)", () => {
  it("AC-4: every section's placeholder shows its pt-BR name, Em breve and one line, in the empty-state style", async () => {
    expect(PLANNER_SECTIONS).toHaveLength(SECTION_NAMES.length);
    for (const [index, section] of PLANNER_SECTIONS.entries()) {
      await using screen = await render(
        <SidebarProvider>
          <PlannerPlaceholderPage section={section} />
        </SidebarProvider>,
        { locale: "pt-BR" },
      );
      const name = SECTION_NAMES[index]!;
      await expect.element(screen.getByText(name, { exact: true }).first()).toBeVisible();
      await expect.element(screen.getByText("Em breve", { exact: true })).toBeVisible();
      expect(screen.container.querySelector('[data-slot="empty"]')).not.toBeNull();
      expect(
        screen.container.querySelector('[data-slot="empty-description"]')?.textContent?.trim(),
        `${section.id}: one line on what it will do`,
      ).toBe(SECTION_LINES[index]);
      expect(screen.container.querySelector('[role="alert"]')).toBeNull();
    }
  });
});
