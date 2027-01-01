import { useGT } from "gt-react";
import { Fragment } from "react";
import { AgentAvatarStyleRow } from "./AgentAvatarStyleRow";
import { AutoIconRow } from "./AutoIconRow";
import { DefaultExecutionMachineRow } from "./DefaultExecutionMachineRow";
import { ImageModelRow } from "./ImageModelRow";
import { ScopedAutoDisplayNameRow } from "./ScopedAutoDisplayNameRow";
import { ScopedAutoPersonaRow } from "./ScopedAutoPersonaRow";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useImageModelCatalog } from "./useImageModelCatalog";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function AhrenaLabsSettings() {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  // One read of the image models, shared by the Image model and Auto icon rows.
  const imageModels = useImageModelCatalog();
  const rows = [
    {
      key: "frameworkAgentCatalogEnabled" as const,
      id: "framework-agent-catalog" as const,
      label: gt`Ahrena agent catalog`,
      description: gt`Choose specialists for new chats on this environment. Turning this off also blocks new Auto selections. Existing chats, drafts and project defaults are preserved.`,
    },
    {
      key: "frameworkAutoEnabled" as const,
      id: "framework-auto" as const,
      label: gt`Ahrena Auto`,
      description: gt`Choose Auto for new chats on this environment. Requires the agent catalog. Existing Auto chats and their delegated work continue when turned off.`,
    },
    {
      key: "explicitHandoffEnabled" as const,
      id: "explicit-handoff" as const,
      label: gt`Continuation handoffs`,
      description: gt`Prepare and confirm continuation in a new chat on this environment. Turning this off preserves chats and prepared handoffs; cancellation remains available.`,
    },
  ];
  return rows.map(({ key, id, label, description }) => (
    <Fragment key={key}>
      <SettingsRow
        {...searchable(id)}
        serverScoped
        settingKeys={[key]}
        description={description}
        control={
          <ScopedSwitch
            settingKeys={[key]}
            checked={settings[key]}
            aria-label={label}
            onCheckedChange={(checked) => update({ [key]: Boolean(checked) })}
          />
        }
      />
      {key === "frameworkAgentCatalogEnabled" ? <AgentAvatarStyleRow /> : null}
      {key === "frameworkAutoEnabled" ? (
        <>
          <ScopedAutoPersonaRow />
          <ScopedAutoDisplayNameRow />
          <ImageModelRow catalog={imageModels} />
          <AutoIconRow catalog={imageModels} />
          <DefaultExecutionMachineRow />
        </>
      ) : null}
    </Fragment>
  ));
}
