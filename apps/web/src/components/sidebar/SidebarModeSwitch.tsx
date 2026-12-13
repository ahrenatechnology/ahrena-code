import type { ReactElement } from "react";
import { T, useGT } from "gt-react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";

export type SidebarMode = "builder" | "planner";

export function SidebarModeSwitch({
  mode,
  onModeChange,
}: {
  mode: SidebarMode;
  onModeChange: (mode: SidebarMode) => void;
}): ReactElement {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Sidebar mode`}
      value={[mode]}
      onValueChange={(next) => {
        const selected = next[0];
        if (selected === "builder" || selected === "planner") onModeChange(selected);
      }}
    >
      <Toggle value="builder">
        <T>Builder</T>
      </Toggle>
      <Toggle value="planner">
        <T>Planner</T>
      </Toggle>
    </ToggleGroup>
  );
}
