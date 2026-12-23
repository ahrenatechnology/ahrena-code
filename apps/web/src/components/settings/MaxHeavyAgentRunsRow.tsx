import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_MAX_HEAVY_AGENT_RUNS,
  MIN_MAX_HEAVY_AGENT_RUNS,
} from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import type { ReactElement } from "react";

import { IntervalSecondsField } from "./IntervalSecondsField";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** How many heavy delegated runs the machine takes at once, on the scoped server settings. */
export function MaxHeavyAgentRunsRow(): ReactElement {
  const gt = useGT();
  const setting = useSearchableSetting();
  const limit = useScopedSettings((settings) => settings.maxHeavyAgentRuns);
  const mixed = useScopedSettingsMixed(["maxHeavyAgentRuns"]);
  const updateSettings = useUpdateScopedSettings();
  const defaultLimit = DEFAULT_UNIFIED_SETTINGS.maxHeavyAgentRuns;
  return (
    <SettingsRow
      serverScoped
      settingKeys={["maxHeavyAgentRuns"]}
      {...setting("max-heavy-agent-runs")}
      description={gt`Implementation, test and review delegations past this number wait in the queue.`}
      resetAction={
        limit !== defaultLimit ? (
          <SettingResetButton
            ariaLabel={gt`Reset the heavy run limit to default`}
            onClick={() => updateSettings({ maxHeavyAgentRuns: defaultLimit })}
          />
        ) : null
      }
      control={
        <IntervalSecondsField
          value={mixed ? null : limit}
          min={MIN_MAX_HEAVY_AGENT_RUNS}
          max={MAX_MAX_HEAVY_AGENT_RUNS}
          step={1}
          labels={{
            decrease: gt`Decrease heavy runs at once`,
            input: gt`Heavy runs at once on this machine`,
            increase: gt`Increase heavy runs at once`,
          }}
          onCommit={(maxHeavyAgentRuns, options) => updateSettings({ maxHeavyAgentRuns }, options)}
        />
      }
    />
  );
}
