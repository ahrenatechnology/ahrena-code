import { useGT } from "gt-react";
import type { ReactElement } from "react";

import { AutoDisplayNameField } from "./AutoDisplayNameField";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** `value` is `null` when the selected environments disagree. */
export function AutoDisplayNameRow({
  value,
  maxLength,
  onValueChange,
}: {
  readonly value: string | null;
  readonly maxLength: number;
  readonly onValueChange: (name: string) => void;
}): ReactElement {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("auto-display-name")}
      settingKeys={["autoDisplayName"]}
      description={gt`The name Auto shows in the composer, the agent shelf and the sidebar. Leave it empty to use Ahrena Auto. Up to ${{ max: maxLength }} characters. Applies to every client of this server.`}
      control={
        <AutoDisplayNameField value={value} maxLength={maxLength} onValueChange={onValueChange} />
      }
    />
  );
}
