import { AUTO_DISPLAY_NAME_MAX_LENGTH } from "@t3tools/contracts";
import type { ReactElement } from "react";

import { AutoDisplayNameRow } from "./AutoDisplayNameRow";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** The Auto display name row wired to the scoped server settings; mount it where the row belongs. */
export function ScopedAutoDisplayNameRow(): ReactElement {
  const autoDisplayName = useScopedSettings((settings) => settings.autoDisplayName);
  const mixed = useScopedSettingsMixed(["autoDisplayName"]);
  const updateSettings = useUpdateScopedSettings();
  return (
    <AutoDisplayNameRow
      value={mixed ? null : autoDisplayName}
      maxLength={AUTO_DISPLAY_NAME_MAX_LENGTH}
      onValueChange={(name) => updateSettings({ autoDisplayName: name })}
    />
  );
}
