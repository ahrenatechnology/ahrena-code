import type { ReactElement } from "react";
import { T, useGT } from "gt-react";
import type { SidebarMode } from "@t3tools/contracts";

import { Toggle, ToggleGroup } from "../ui/toggle-group";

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
      className="w-full"
      value={[mode]}
      onValueChange={(next) => {
        const selected = next[0];
        if (selected === "builder" || selected === "planner") onModeChange(selected);
      }}
    >
      <Toggle className="flex-1" value="builder">
        <T>Builder</T>
      </Toggle>
      <Toggle className="flex-1" value="planner">
        <T>Planner</T>
      </Toggle>
    </ToggleGroup>
  );
}
