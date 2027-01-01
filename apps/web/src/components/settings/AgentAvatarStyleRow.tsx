import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  AGENT_AVATAR_NAMES,
  AUTO_ICON_MAX_BYTES,
  type AgentAvatarStyle,
  type AutoIconPreview,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { type ReactElement, useRef, useState } from "react";

import { agentAvatarSrc } from "../agentAvatar.logic";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { autoIconRequests } from "./autoIconRequests";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useAutoIconConnection } from "./useAutoIconConnection";
import { type AvatarOwner, useCustomAvatarUrl } from "./useAutoIconUrl";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];
const STYLES: ReadonlyArray<AgentAvatarStyle> = ["characters", "animals", "custom"];
const STYLE_LABELS = {
  characters: msg({ context: "avatar style" })`Characters`,
  animals: msg({ context: "avatar style" })`Animals`,
  custom: msg({ context: "avatar style" })`Custom`,
} satisfies Record<AgentAvatarStyle, unknown>;
const PREVIEWED: ReadonlyArray<AvatarOwner> = [
  "athena",
  "apollo",
  "argos",
  "daedalus",
  "iris",
  "auto",
];
const OWNERS: ReadonlyArray<AvatarOwner> = ["auto", ...AGENT_AVATAR_NAMES];

const titleOf = (owner: AvatarOwner) =>
  owner === "auto" ? "Ahrena Auto" : owner[0]!.toUpperCase() + owner.slice(1);

type Revisions = (owner: AvatarOwner) => string;

type Step =
  | { readonly kind: "idle" }
  | {
      readonly kind: "preview";
      readonly owner: AvatarOwner;
      readonly preview: AutoIconPreview;
      readonly fileName: string;
      readonly saving: boolean;
    };

type Notice = {
  readonly owner: AvatarOwner;
  readonly reason: "invalid-type" | "too-large" | "save" | "upload";
  readonly name: string;
};

const requestsFor = (prepared: PreparedConnection, owner: AvatarOwner) =>
  owner === "auto"
    ? {
        upload: (bytes: Uint8Array) => autoIconRequests.upload(prepared, bytes),
        accept: (previewId: string) => autoIconRequests.accept(prepared, previewId),
        remove: () => autoIconRequests.remove(prepared),
      }
    : {
        upload: (bytes: Uint8Array) => autoIconRequests.agentUpload(prepared, owner, bytes),
        accept: (previewId: string) => autoIconRequests.agentAccept(prepared, owner, previewId),
        remove: () => autoIconRequests.agentRemove(prepared, owner),
      };

function Avatar(props: {
  readonly owner: AvatarOwner;
  readonly avatarStyle: AgentAvatarStyle;
  readonly revision: string;
  readonly prepared: PreparedConnection | null;
  readonly alt: string;
}): ReactElement {
  const custom = useCustomAvatarUrl(
    props.prepared,
    props.owner,
    props.avatarStyle === "custom" ? props.revision : "",
  );
  return (
    <img
      src={agentAvatarSrc(props.avatarStyle, props.owner, custom)}
      alt={props.alt}
      width={48}
      height={48}
      decoding="async"
      className="size-12 shrink-0 rounded-full object-cover"
    />
  );
}

function useNoticeText() {
  const gt = useGT();
  return (notice: Notice): string => {
    switch (notice.reason) {
      case "invalid-type":
        return gt`${{ name: notice.name }} isn't a PNG, JPEG or WebP image. The avatar is unchanged.`;
      case "too-large":
        return gt`${{ name: notice.name }} is larger than 2 MB. Choose a PNG, JPEG or WebP up to 2 MB. The avatar is unchanged.`;
      case "upload":
        return gt`Couldn't read ${{ name: notice.name }}. The avatar is unchanged.`;
      case "save":
        return gt`Couldn't save the image. Try again.`;
    }
  };
}

/** Settings > Labs: how every agent is drawn, and in Custom one uploaded image per agent. */
export function AgentAvatarStyleRow(): ReactElement {
  const gt = useGT();
  const m = useMessages();
  const searchable = useSearchableSetting();
  const style = useScopedSettings((settings) => settings.agentAvatarStyle);
  const autoRevision = useScopedSettings((settings) => settings.autoIconRevision);
  const agentRevisions = useScopedSettings((settings) => settings.agentAvatarRevisions);
  const mixed = useScopedSettingsMixed(["agentAvatarStyle"]);
  const update = useUpdateScopedSettings();
  const prepared = useAutoIconConnection();
  const noticeText = useNoticeText();
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [notice, setNotice] = useState<Notice | null>(null);
  const fileInputs = useRef(new Map<AvatarOwner, HTMLInputElement>());
  // Bumped by each new upload and by Discard, so a late answer is dropped.
  const attempt = useRef(0);

  const revisionOf: Revisions = (owner) =>
    owner === "auto" ? autoRevision : (agentRevisions[owner] ?? "");

  const pick = async (owner: AvatarOwner, file: File | undefined) => {
    if (file === undefined || prepared === null) return;
    if (!ACCEPTED.includes(file.type))
      return setNotice({ owner, reason: "invalid-type", name: file.name });
    if (file.size > AUTO_ICON_MAX_BYTES)
      return setNotice({ owner, reason: "too-large", name: file.name });
    const current = ++attempt.current;
    setNotice(null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    requestsFor(prepared, owner)
      .upload(bytes)
      .then(
        (preview) => {
          if (current === attempt.current)
            setStep({ kind: "preview", owner, preview, fileName: file.name, saving: false });
        },
        () => {
          if (current === attempt.current) setNotice({ owner, reason: "upload", name: file.name });
        },
      );
  };
  const discard = () => {
    attempt.current += 1;
    setStep({ kind: "idle" });
  };
  const accept = (preview: Extract<Step, { kind: "preview" }>) => {
    if (prepared === null) return;
    setNotice(null);
    setStep({ ...preview, saving: true });
    requestsFor(prepared, preview.owner)
      .accept(preview.preview.previewId)
      .then(
        () => setStep({ kind: "idle" }),
        () => {
          setStep({ ...preview, saving: false });
          setNotice({ owner: preview.owner, reason: "save", name: preview.fileName });
        },
      );
  };
  const remove = (owner: AvatarOwner) => {
    if (prepared === null) return;
    setNotice(null);
    requestsFor(prepared, owner)
      .remove()
      .catch(() => setNotice({ owner, reason: "save", name: "" }));
  };

  const agentRow = (owner: AvatarOwner) => {
    const title = titleOf(owner);
    const previewing = step.kind === "preview" && step.owner === owner ? step : null;
    const current = (
      <Avatar
        owner={owner}
        avatarStyle="custom"
        revision={revisionOf(owner)}
        prepared={prepared}
        alt={title}
      />
    );
    return (
      <div
        key={owner}
        data-agent-avatar={owner}
        className="flex flex-wrap items-center gap-2 border-t border-border py-2 first:border-t-0"
      >
        <span className="w-28 shrink-0 text-sm font-medium">{title}</span>
        {previewing ? (
          <>
            {current}
            <span aria-hidden className="text-muted-foreground">
              →
            </span>
            <img
              src={`data:${previewing.preview.mimeType};base64,${previewing.preview.dataBase64}`}
              alt={gt`Preview`}
              className="size-12 shrink-0 rounded-full object-cover"
            />
            <Button size="sm" variant="outline" disabled={previewing.saving} onClick={discard}>
              {gt`Discard`}
            </Button>
            <Button size="sm" disabled={previewing.saving} onClick={() => accept(previewing)}>
              {previewing.saving ? gt`Saving…` : gt`Use this image`}
            </Button>
            <p className="basis-full text-xs text-muted-foreground">
              {gt`Preview of ${{ fileName: previewing.fileName }}. Nothing changes until you use it.`}
            </p>
          </>
        ) : (
          <>
            {current}
            <input
              ref={(input) => {
                if (input) fileInputs.current.set(owner, input);
                else fileInputs.current.delete(owner);
              }}
              type="file"
              accept={ACCEPTED.join(",")}
              className="hidden"
              onChange={(event) => {
                void pick(owner, event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={step.kind === "preview"}
              aria-label={gt`Upload image for ${{ title }}`}
              onClick={() => fileInputs.current.get(owner)?.click()}
            >
              {gt`Upload image`}
            </Button>
            {revisionOf(owner) !== "" ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={step.kind === "preview"}
                aria-label={gt`Remove image for ${{ title }}`}
                onClick={() => remove(owner)}
              >
                {gt`Remove image`}
              </Button>
            ) : null}
          </>
        )}
        {owner === "auto" ? (
          <p className="basis-full text-xs text-muted-foreground">
            {gt`The same Auto icon; it shows only in Custom. Without one, Mentor shows.`}
          </p>
        ) : null}
        {notice !== null && notice.owner === owner ? (
          <p role="alert" className="basis-full text-sm text-destructive">
            {noticeText(notice)}
          </p>
        ) : null}
      </div>
    );
  };

  const shown = mixed ? null : style;
  return (
    <SettingsRow
      serverScoped
      {...searchable("agent-avatar-style")}
      settingKeys={["agentAvatarStyle"]}
      description={gt`How the agents look. Applies to every agent and to all your connected environments. In Custom, upload a PNG, JPEG or WebP up to 2 MB per agent.`}
      control={
        <Select
          value={shown}
          disabled={mixed}
          onValueChange={(next) => {
            if (next === null || next === shown) return;
            setStep({ kind: "idle" });
            setNotice(null);
            update({ agentAvatarStyle: next });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Avatar style`}>
            <SelectValue>
              {(value: AgentAvatarStyle | null) =>
                value === null ? gt`Mixed` : m(STYLE_LABELS[value])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {STYLES.map((value) => (
              <SelectItem key={value} hideIndicator value={value}>
                {m(STYLE_LABELS[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    >
      {shown === null ? (
        <p className="text-sm text-muted-foreground">{gt`The selected environments use different styles. Choose a single environment to upload images.`}</p>
      ) : (
        <>
          <div role="group" aria-label={gt`Style preview`} className="flex flex-wrap gap-3">
            {PREVIEWED.map((owner) => (
              <figure key={owner} className="flex w-16 flex-col items-center gap-1 text-center">
                <Avatar
                  owner={owner}
                  avatarStyle={shown}
                  revision={revisionOf(owner)}
                  prepared={prepared}
                  alt=""
                />
                <figcaption className="text-2xs text-muted-foreground">{titleOf(owner)}</figcaption>
              </figure>
            ))}
          </div>
          {shown === "custom" ? <div className="flex flex-col">{OWNERS.map(agentRow)}</div> : null}
        </>
      )}
    </SettingsRow>
  );
}
