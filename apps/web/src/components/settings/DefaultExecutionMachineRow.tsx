import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ReactElement } from "react";

import { useLinkedEnvironments } from "../../state/peerLinks";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** Select value standing for `null`; a select item needs a string. */
const THIS_MACHINE = "this-machine";
type MachineValue = EnvironmentId | typeof THIS_MACHINE;

/** Where Auto's delegations run when they name no machine, on the scoped server settings. */
export function DefaultExecutionMachineRow(): ReactElement {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const scopedEnvironmentId = useSettingsScope().target?.environmentId ?? null;
  const stored = useScopedSettings((settings) => settings.defaultExecutionEnvironmentId);
  const mixed = useScopedSettingsMixed(["defaultExecutionEnvironmentId"]);
  const updateSettings = useUpdateScopedSettings();
  const remote = stored === scopedEnvironmentId ? null : stored;
  const linked = useLinkedEnvironments(scopedEnvironmentId, remote ?? undefined);

  const machineName = (value: MachineValue) =>
    value === THIS_MACHINE ? gt`This machine` : (linked.get(value) ?? gt`Unlinked machine`);
  const values: MachineValue[] = [THIS_MACHINE, ...linked.keys()];
  if (remote !== null && !linked.has(remote)) values.push(remote);
  const shown: MachineValue | null = mixed ? null : (remote ?? THIS_MACHINE);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["defaultExecutionEnvironmentId"]}
      {...searchableSetting("default-execution-machine")}
      description={
        <>
          {gt`Implementation, test and review tasks that Ahrena Auto delegates without choosing a machine run here.`}
          {linked.size === 0 ? (
            <span className="block">
              {gt`Link an environment in Connections settings to choose another machine.`}
            </span>
          ) : null}
        </>
      }
      resetAction={
        stored !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset the default execution machine to this machine`}
            onClick={() => updateSettings({ defaultExecutionEnvironmentId: null })}
          />
        ) : null
      }
      control={
        <Select<MachineValue>
          value={shown}
          onValueChange={(value) => {
            if (value === null || value === shown) return;
            updateSettings({
              defaultExecutionEnvironmentId: value === THIS_MACHINE ? null : value,
            });
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-full sm:w-48"
            aria-label={gt`Default execution machine`}
          >
            <SelectValue>
              {(value: MachineValue | null) => (value === null ? gt`Mixed` : machineName(value))}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {values.map((value) => (
              <SelectItem key={value} hideIndicator value={value}>
                {machineName(value)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
