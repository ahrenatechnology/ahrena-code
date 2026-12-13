import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";
import type { SidebarMode } from "@t3tools/contracts";

import { render } from "../../../test/render";
import { SidebarModeSwitch } from "./SidebarModeSwitch";

const modeOption = (name: "Builder" | "Planner") => page.getByRole("button", { name, exact: true });

function ControlledSwitch({ onModeChange }: { onModeChange: (mode: SidebarMode) => void }) {
  const [mode, setMode] = useState<SidebarMode>("builder");
  return (
    <SidebarModeSwitch
      mode={mode}
      onModeChange={(next) => {
        setMode(next);
        onModeChange(next);
      }}
    />
  );
}

describe("SidebarModeSwitch (#103)", () => {
  it("AC-1 and AC-10: the switch marks the given mode, is operable by keyboard and cannot be emptied", async () => {
    const onModeChange = vi.fn();
    await using screen = await render(<ControlledSwitch onModeChange={onModeChange} />, {
      locale: "pt-BR",
    });

    await expect
      .element(screen.getByRole("group", { name: "Modo da barra lateral" }))
      .toBeVisible();
    await expect.element(modeOption("Builder")).toHaveAttribute("aria-pressed", "true");
    await expect.element(modeOption("Planner")).toHaveAttribute("aria-pressed", "false");

    await userEvent.tab();
    await expect.element(modeOption("Builder")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(modeOption("Planner")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(modeOption("Planner")).toHaveAttribute("aria-pressed", "true");
    expect(onModeChange).toHaveBeenLastCalledWith("planner");

    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard(" ");
    await expect.element(modeOption("Builder")).toHaveAttribute("aria-pressed", "true");
    expect(onModeChange).toHaveBeenLastCalledWith("builder");

    onModeChange.mockClear();
    await userEvent.keyboard("{Enter}");
    await expect.element(modeOption("Builder")).toHaveAttribute("aria-pressed", "true");
    expect(onModeChange).not.toHaveBeenCalled();
  });
});
