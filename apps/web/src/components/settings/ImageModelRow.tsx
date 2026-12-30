import type { ImageGenerationModel, ImageModelCatalog } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { type ReactElement, useState } from "react";

import {
  Select,
  SelectGroup,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { autoIconRequests } from "./autoIconRequests";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useAutoIconConnection } from "./useAutoIconConnection";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const NONE = "none";
const SOURCE_LABELS = { openai: "OpenAI", xai: "xAI", openrouter: "OpenRouter" } as const;
const key = (model: ImageGenerationModel) => `${model.source}:${model.model}`;

type Catalog = ImageModelCatalog | "loading" | "failed" | null;

/** Settings > Labs: the model that draws a custom icon for Ahrena Auto. */
export function ImageModelRow(): ReactElement {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const selected = useScopedSettings((settings) => settings.imageGenerationModel);
  const mixed = useScopedSettingsMixed(["imageGenerationModel"]);
  const update = useUpdateScopedSettings();
  const prepared = useAutoIconConnection();
  const [catalog, setCatalog] = useState<Catalog>(null);
  // The catalog is asked only when the person opens the picker.
  const load = () => {
    if (prepared === null || (catalog !== null && catalog !== "failed")) return;
    setCatalog("loading");
    autoIconRequests.models(prepared).then(setCatalog, () => setCatalog("failed"));
  };
  const models = typeof catalog === "object" && catalog !== null ? catalog.sources : [];
  const value = mixed ? null : selected === null ? NONE : key(selected);
  const label = (current: string | null) => {
    if (current === null) return gt`Mixed`;
    if (current === NONE || selected === null) return gt`None`;
    const listed = models
      .find(({ source }) => source === selected.source)
      ?.models.find(({ id }) => id === selected.model);
    return listed?.name ?? selected.model;
  };
  return (
    <SettingsRow
      serverScoped
      {...searchable("image-generation-model")}
      settingKeys={["imageGenerationModel"]}
      description={gt`The model that draws a custom icon for Ahrena Auto, from the cloud keys and providers this installation has configured. The account behind the chosen model is billed for each image. Applies to every client of this server.`}
      control={
        <Select
          value={value}
          onOpenChange={(open) => open && load()}
          onValueChange={(next) => {
            if (next === null || next === value) return;
            if (next === NONE) return update({ imageGenerationModel: null });
            const [source, ...rest] = next.split(":");
            const model = models.find((entry) => entry.source === source);
            if (model)
              update({ imageGenerationModel: { source: model.source, model: rest.join(":") } });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Image model`}>
            <SelectValue>{label}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value={NONE}>
              {gt`None`}
            </SelectItem>
            {catalog === "loading" ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">{gt`Loading models…`}</p>
            ) : null}
            {catalog === "failed" ? (
              <p className="px-2 py-1 text-xs text-destructive">{gt`Could not load the models.`}</p>
            ) : null}
            {models.map(({ source, models: listed, failure }) => (
              <SelectGroup key={source}>
                <SelectSeparator />
                <p className="px-2 py-1 text-xs font-medium text-muted-foreground">
                  {SOURCE_LABELS[source]}
                </p>
                {failure ? (
                  <p className="px-2 py-1 text-xs text-destructive">
                    {gt`Couldn't load models from ${{ source: SOURCE_LABELS[source] }}.`}
                  </p>
                ) : null}
                {listed.map((model) => (
                  <SelectItem key={model.id} hideIndicator value={key({ source, model: model.id })}>
                    {model.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
