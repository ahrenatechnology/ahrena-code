import type { ReactElement } from "react";

import { AutoPersonaRow } from "./AutoPersonaRow";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** The Auto persona row wired to the scoped server settings; mount it where the row belongs. */
export function ScopedAutoPersonaRow(): ReactElement {
  const autoPersona = useScopedSettings((settings) => settings.autoPersona);
  const mixed = useScopedSettingsMixed(["autoPersona"]);
  const updateSettings = useUpdateScopedSettings();
  return (
    <AutoPersonaRow
      value={mixed ? null : autoPersona}
      onValueChange={(persona) => updateSettings({ autoPersona: persona })}
    />
  );
}
