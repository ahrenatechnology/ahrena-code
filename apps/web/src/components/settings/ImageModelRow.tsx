import type { ImageGenerationModel } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import type { ReactElement } from "react";

import { Button } from "../ui/button";

import {
  Select,
  SelectGroup,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { type ImageModelCatalogState, isModelUnavailable } from "./useImageModelCatalog";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const NONE = "none";
const SOURCE_LABELS = { openai: "OpenAI", xai: "xAI", openrouter: "OpenRouter" } as const;
const key = (model: ImageGenerationModel) => `${model.source}:${model.model}`;

const linkClass = "underline underline-offset-2";

/** Settings > Labs: the model that draws a custom icon for Ahrena Auto. */
export function ImageModelRow({
  catalog: { catalog, retry },
}: {
  readonly catalog: ImageModelCatalogState;
}): ReactElement {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const selected = useScopedSettings((settings) => settings.imageGenerationModel);
  const mixed = useScopedSettingsMixed(["imageGenerationModel"]);
  const update = useUpdateScopedSettings();
  const models = typeof catalog === "object" ? catalog.sources : [];
  const empty = typeof catalog === "object" && models.length === 0;
  const unavailable = !mixed && isModelUnavailable(catalog, selected);
  const failingSources = catalog === "failed" ? null : models.filter(({ failure }) => failure);
  const value = mixed ? null : selected === null ? NONE : key(selected);
  const label = (current: string | null) => {
    if (current === null) return gt`Mixed`;
    if (current === NONE || selected === null) return gt`None`;
    if (unavailable) return gt`${{ model: selected.model }} (unavailable)`;
    const listed = models
      .find(({ source }) => source === selected.source)
      ?.models.find(({ id }) => id === selected.model);
    return listed?.name ?? selected.model;
  };
  const tryAgain = (
    <Button size="xs" variant="outline" className="ms-2" onClick={retry}>
      {gt`Try again`}
    </Button>
  );
  const status = mixed ? null : empty ? (
    <p className="text-xs text-muted-foreground">
      <T>
        No configured source can generate images yet. Add a cloud key in{" "}
        <Link to="/settings/voice" className={linkClass}>
          Voice settings
        </Link>
        , or set up a provider that offers image models in{" "}
        <Link to="/settings/providers" className={linkClass}>
          Providers
        </Link>
        .
      </T>
    </p>
  ) : failingSources === null ? (
    <p className="text-xs text-destructive">
      <span>{gt`Could not load the models.`}</span>
      {tryAgain}
    </p>
  ) : failingSources.length > 0 ? (
    <p className="text-xs text-destructive">
      {failingSources.map(({ source }) => (
        <span key={source} className="me-1">
          {gt`Couldn't load models from ${{ source: SOURCE_LABELS[source] }}.`}
        </span>
      ))}
      {tryAgain}
    </p>
  ) : unavailable && selected !== null ? (
    <p className="text-xs text-warning-foreground">
      <T>
        Configure <Var>{SOURCE_LABELS[selected.source]}</Var> again in{" "}
        <Link to="/settings/voice" className={linkClass}>
          Voice settings
        </Link>{" "}
        or{" "}
        <Link to="/settings/providers" className={linkClass}>
          Providers
        </Link>
        , or choose another model.
      </T>
    </p>
  ) : null;
  return (
    <SettingsRow
      serverScoped
      {...searchable("image-generation-model")}
      settingKeys={["imageGenerationModel"]}
      description={gt`The model that draws a custom icon for Ahrena Auto, from the cloud keys and providers this installation has configured. The account behind the chosen model is billed for each image. Applies to every client of this server.`}
      status={status}
      control={
        <Select
          value={value}
          disabled={empty && selected === null}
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
