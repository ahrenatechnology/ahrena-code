import {
  AUTO_ICON_DESCRIPTION_MAX_LENGTH,
  AUTO_ICON_MAX_BYTES,
  type AutoIconPreview,
  DEFAULT_AUTO_DISPLAY_NAME,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { type ReactElement, useRef, useState } from "react";

import { agentAvatarSrc } from "../agentAvatar.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { type AutoIconFailure, autoIconFailure, autoIconRequests } from "./autoIconRequests";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useAutoIconConnection } from "./useAutoIconConnection";
import { useAutoIconUrl } from "./useAutoIconUrl";
import { type ImageModelCatalogState, isModelUnavailable } from "./useImageModelCatalog";
import { useScopedSettings, useScopedSettingsMixed } from "./useScopedSettings";

const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];

type Step =
  | { readonly kind: "idle" }
  | { readonly kind: "generating" }
  | { readonly kind: "preview"; readonly preview: AutoIconPreview; readonly saving: boolean };

type Notice =
  | { readonly kind: "failure"; readonly reason: AutoIconFailure }
  | { readonly kind: "file"; readonly reason: "invalid-type" | "too-large"; readonly name: string }
  | { readonly kind: "save" };

function useNoticeText(model: string) {
  const gt = useGT();
  return (notice: Notice): string => {
    if (notice.kind === "save") return gt`Couldn't save the icon. Try again.`;
    if (notice.kind === "file")
      return notice.reason === "too-large"
        ? gt`${{ name: notice.name }} is larger than 2 MB. Choose a PNG, JPEG or WebP up to 2 MB. Your icon is unchanged.`
        : gt`${{ name: notice.name }} isn't a PNG, JPEG or WebP image. Your icon is unchanged.`;
    switch (notice.reason) {
      case "unavailable":
        return gt`${{ model }} didn't respond. Try again, choose another model or upload an image. Your icon is unchanged.`;
      case "refused":
        return gt`${{ model }} refused this request. Change the description and try again, or upload an image. Your icon is unchanged.`;
      case "quota":
        return gt`The ${{ model }} account is over its quota or has no credit. You can upload an image instead. Your icon is unchanged.`;
      case "invalid-type":
        return gt`This file isn't a PNG, JPEG or WebP image. Your icon is unchanged.`;
      case "too-large":
        return gt`The image is larger than 2 MB. Your icon is unchanged.`;
      case "preview-expired":
        return gt`This preview expired. Generate or upload the icon again.`;
      case "no-model":
        return gt`Choose an image model first. Your icon is unchanged.`;
      case "failed":
        return gt`Something went wrong. Your icon is unchanged.`;
    }
  };
}

/** The stored icon, whatever the avatar style; the style's Auto image while none is applied. */
function Portrait({ src, label }: { readonly src: string | null; readonly label: string }) {
  const style = useScopedSettings((settings) => settings.agentAvatarStyle);
  return (
    <img
      src={src ?? agentAvatarSrc(style, "auto", null)}
      alt={label}
      className="size-12 shrink-0 rounded-full object-cover"
    />
  );
}

/** Settings > Labs: Ahrena Auto's icon, uploaded or generated, previewed before it applies. */
export function AutoIconRow({
  catalog,
}: {
  readonly catalog: ImageModelCatalogState;
}): ReactElement {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const model = useScopedSettings((settings) => settings.imageGenerationModel);
  const revision = useScopedSettings((settings) => settings.autoIconRevision);
  const name =
    useScopedSettings((settings) => settings.autoDisplayName) || DEFAULT_AUTO_DISPLAY_NAME;
  const mixed = useScopedSettingsMixed(["autoIconRevision", "imageGenerationModel"]);
  const prepared = useAutoIconConnection();
  const iconUrl = useAutoIconUrl(prepared, revision);
  const noticeText = useNoticeText(model?.model ?? "");
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [notice, setNotice] = useState<Notice | null>(null);
  const [description, setDescription] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Bumped by Cancel and by each new request, so a late answer is dropped.
  const attempt = useRef(0);

  const toPreview = (request: Promise<AutoIconPreview>, from: string | null) => {
    const current = ++attempt.current;
    setNotice(null);
    setFileName(from);
    request.then(
      (preview) => {
        if (current === attempt.current) setStep({ kind: "preview", preview, saving: false });
      },
      (error: unknown) => {
        if (current !== attempt.current) return;
        setStep({ kind: "idle" });
        setNotice({ kind: "failure", reason: autoIconFailure(error) });
      },
    );
  };
  const generate = () => {
    if (prepared === null) return;
    setStep({ kind: "generating" });
    toPreview(autoIconRequests.generate(prepared, description.trim()), null);
  };
  const pick = async (file: File | undefined) => {
    if (file === undefined || prepared === null) return;
    if (!ACCEPTED.includes(file.type))
      return setNotice({ kind: "file", reason: "invalid-type", name: file.name });
    if (file.size > AUTO_ICON_MAX_BYTES)
      return setNotice({ kind: "file", reason: "too-large", name: file.name });
    const bytes = new Uint8Array(await file.arrayBuffer());
    toPreview(autoIconRequests.upload(prepared, bytes), file.name);
  };
  const cancel = () => {
    attempt.current += 1;
    setStep({ kind: "idle" });
  };
  const accept = (preview: AutoIconPreview) => {
    if (prepared === null) return;
    setStep({ kind: "preview", preview, saving: true });
    autoIconRequests.accept(prepared, preview.previewId).then(
      () => setStep({ kind: "idle" }),
      () => {
        setStep({ kind: "preview", preview, saving: false });
        setNotice({ kind: "save" });
      },
    );
  };
  const remove = () => {
    if (prepared === null) return;
    setNotice(null);
    autoIconRequests.remove(prepared).catch(() => setNotice({ kind: "save" }));
  };

  const busy = step.kind !== "idle";
  // A model that left the catalog keeps its place, but cannot draw.
  const unavailable = isModelUnavailable(catalog.catalog, model);
  const canGenerate = model !== null && !unavailable;
  const control = mixed ? (
    <p className="text-sm text-muted-foreground">{gt`Choose a single environment to change its icon.`}</p>
  ) : step.kind === "preview" ? (
    <div className="flex items-center gap-2">
      <Portrait src={iconUrl} label={gt`Current icon`} />
      <img
        src={`data:${step.preview.mimeType};base64,${step.preview.dataBase64}`}
        alt={gt`Preview`}
        className="size-12 shrink-0 rounded-full object-cover"
      />
      <Button
        size="sm"
        variant="outline"
        disabled={step.saving}
        onClick={() => setStep({ kind: "idle" })}
      >
        {gt`Discard`}
      </Button>
      <Button size="sm" disabled={step.saving} onClick={() => accept(step.preview)}>
        {step.saving ? gt`Saving…` : gt`Use this icon`}
      </Button>
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <Portrait src={iconUrl} label={gt`Auto icon`} />
      {canGenerate ? (
        <Input
          size="sm"
          className="w-full sm:w-48"
          aria-label={gt`Description (optional)`}
          placeholder={gt`Description (optional)`}
          maxLength={AUTO_ICON_DESCRIPTION_MAX_LENGTH}
          value={description}
          disabled={busy}
          onChange={(event) => setDescription(event.target.value)}
        />
      ) : null}
      <input
        ref={fileInput}
        type="file"
        accept={ACCEPTED.join(",")}
        className="hidden"
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => fileInput.current?.click()}
      >
        {gt`Upload image`}
      </Button>
      {model !== null ? (
        <Button size="sm" disabled={busy || unavailable} onClick={generate}>
          {busy ? gt`Generating…` : gt`Generate`}
        </Button>
      ) : null}
      {step.kind === "generating" ? (
        <Button size="sm" variant="ghost" onClick={cancel}>
          {gt`Cancel`}
        </Button>
      ) : null}
      {revision !== "" && step.kind !== "generating" ? (
        <Button size="sm" variant="ghost" disabled={busy} onClick={remove}>
          {gt`Remove custom icon`}
        </Button>
      ) : null}
    </div>
  );
  const status =
    step.kind === "generating" ? (
      <p className="text-xs text-muted-foreground">{gt`This can take up to a minute.`}</p>
    ) : step.kind === "preview" ? (
      <p className="text-xs text-muted-foreground">
        {fileName === null
          ? gt`Preview. Nothing changes until you use it.`
          : gt`Preview of ${{ fileName }}. Nothing changes until you use it.`}
      </p>
    ) : null;
  return (
    <SettingsRow
      serverScoped
      {...searchable("auto-icon")}
      settingKeys={["autoIconRevision"]}
      description={
        !canGenerate
          ? gt`The icon shown for ${{ name }}. Upload a PNG, JPEG or WebP up to 2 MB. Applies to every client of this server.`
          : gt`The icon shown for ${{ name }}. Upload a PNG, JPEG or WebP up to 2 MB, or generate one: the name and your description are then sent to the image model. Applies to every client of this server.`
      }
      status={status}
      control={control}
    >
      {notice === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {noticeText(notice)}
        </p>
      )}
    </SettingsRow>
  );
}
