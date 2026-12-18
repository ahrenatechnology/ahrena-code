import { CheckIcon, CpuIcon, DownloadIcon, ListIcon, XIcon } from "lucide-react";
import { select, T, useGT, Var } from "gt-react";
import { useId, type ReactElement } from "react";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";

import { Button } from "../ui/button";
import { SelectGroup, SelectGroupLabel, SelectItem } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import {
  formatSize,
  localModelItemView,
  type LocalModelFailureReason,
  type LocalModelGroupState,
  type LocalModelOption,
} from "./LocalModelChoices.logic";
import { scrollToSettingsTarget } from "./settingsLayout";

/** The progress bar and its text, as the Models list shows a download. */
export function ModelDownloadProgress({
  name,
  percent,
  verifying,
}: {
  readonly name: string;
  readonly percent: number;
  readonly verifying: boolean;
}): ReactElement {
  const gt = useGT();
  return (
    <div>
      <div
        role="progressbar"
        aria-label={gt`${{ name }} download progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full bg-primary transition-[width] duration-200"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="mt-1 text-2xs text-muted-foreground">
        {verifying ? gt`Verifying download…` : gt`${{ percent }}% downloaded`}
      </p>
    </div>
  );
}

function LocalModelItem({
  option,
  state,
}: {
  readonly option: LocalModelOption;
  readonly state: LocalModelGroupState;
}) {
  const gt = useGT();
  const hintId = useId();
  const view = localModelItemView(option, state);
  const size = formatSize(option.size);
  return (
    <SelectItem
      value={option.value}
      disabled={view.disabled}
      aria-label={option.name}
      aria-describedby={hintId}
    >
      <span className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 flex-col">
          {option.name}
          <span id={hintId} className="text-xs text-muted-foreground">
            {view.hint === "loading" ? (
              <Skeleton className="mt-1 h-3 w-28" />
            ) : view.hint === "unsupported" ? (
              gt`Not available on this environment`
            ) : view.hint === "waiting" ? (
              gt`${{ size }} · Wait for the current download`
            ) : view.hint === "installed" ? (
              gt`${{ size }} · Downloaded`
            ) : (
              gt`${{ size }} · Not downloaded`
            )}
          </span>
        </span>
        {view.icon === "check" ? (
          <CheckIcon aria-hidden />
        ) : view.icon === "download" ? (
          <DownloadIcon aria-hidden />
        ) : null}
      </span>
    </SelectItem>
  );
}

/**
 * The local models of one environment, as a group of the `Transcribe with` list. `environmentLabel`
 * is `null` when there is one environment, so the label reads `Local models`.
 */
export function LocalModelGroup({
  environmentLabel,
  state,
  models,
}: {
  readonly environmentLabel: string | null;
  readonly state: LocalModelGroupState;
  readonly models: readonly LocalModelOption[];
}): ReactElement {
  return (
    <SelectGroup>
      <SelectGroupLabel>
        {environmentLabel === null ? (
          <T>Local models</T>
        ) : (
          <T>
            Local models on <Var>{environmentLabel}</Var>
          </T>
        )}
      </SelectGroupLabel>
      {models.map((option) => (
        <LocalModelItem key={option.value} option={option} state={state} />
      ))}
    </SelectGroup>
  );
}

export type LocalModelMessageProps =
  | {
      readonly kind: "downloading";
      readonly name: string;
      readonly size: number;
      readonly downloaded: number;
      readonly verifying: boolean;
      readonly canCancel: boolean;
      readonly onCancel: () => void;
    }
  /** `previousChoice` is `null` when the Builder never chose anything (`Not set`). */
  | { readonly kind: "cancelled"; readonly previousChoice: string | null }
  | {
      readonly kind: "failed";
      readonly name: string;
      readonly reason: LocalModelFailureReason;
      readonly previousChoice: string | null;
      readonly onRetry: () => void;
    };

/** The message area under the helper: progress, cancelled or failed. */
export function LocalModelMessage(props: LocalModelMessageProps): ReactElement {
  const gt = useGT();
  if (props.kind === "downloading") {
    const { name } = props;
    const size = formatSize(props.size);
    return (
      <div className="flex flex-col gap-1.5 pb-2">
        <p className="text-xs text-muted-foreground">
          {gt`Downloading ${{ name }} (${{ size }}). It becomes your choice when the download finishes.`}
        </p>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <ModelDownloadProgress
              name={name}
              percent={speechModelDownloadPercent(props.downloaded, props.size)}
              verifying={props.verifying}
            />
          </div>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={gt`Cancel ${{ name }} download`}
            disabled={!props.canCancel}
            onClick={props.onCancel}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>
    );
  }
  if (props.kind === "cancelled") {
    const previous = props.previousChoice;
    return (
      <p role="status" className="pb-2 text-xs text-muted-foreground">
        {previous === null
          ? gt`Download cancelled. Nothing was changed.`
          : gt`Download cancelled. ${{ previous }} is still selected.`}
      </p>
    );
  }
  const { name, reason } = props;
  const previous = props.previousChoice;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pb-2">
      <p className="text-xs text-destructive">
        {previous === null
          ? gt`Could not download ${{ name }}: ${select({ reason }, { unreachable: "the environment could not be reached", verification: "the file did not pass verification", other: "something went wrong" })}. Nothing was changed.`
          : gt`Could not download ${{ name }}: ${select({ reason }, { unreachable: "the environment could not be reached", verification: "the file did not pass verification", other: "something went wrong" })}. ${{ previous }} is still selected.`}
      </p>
      <Button size="xs" variant="outline" onClick={props.onRetry}>
        <T>Try again</T>
      </Button>
    </div>
  );
}

/** Scrolls to the Models row and moves focus there; it never changes the destination. */
export function AllModelsButton(): ReactElement {
  const gt = useGT();
  return (
    <Button
      type="button"
      size="xs"
      variant="link"
      aria-label={gt`Browse all transcription models`}
      onClick={() => scrollToSettingsTarget("speech-models")}
    >
      <ListIcon aria-hidden />
      <T>All models</T>
    </Button>
  );
}

/** The trigger's content when a local model is the choice. */
export function LocalModelTriggerValue({ name }: { readonly name: string }): ReactElement {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <CpuIcon aria-hidden className="size-4" />
      <span className="truncate">{name}</span>
    </span>
  );
}

export type TranscribeWithHelper =
  | { readonly kind: "default" }
  /** Several environments: the trigger names the model, the helper names where it runs. */
  | { readonly kind: "runs-on"; readonly modelName: string; readonly environmentLabel: string }
  /** `reason` is the status's `reason` field, written by the server for the Builder to read. */
  | { readonly kind: "unsupported"; readonly environmentLabel: string; readonly reason: string };

export function useTranscribeWithDescription(helper: TranscribeWithHelper): string {
  const gt = useGT();
  if (helper.kind === "runs-on") {
    const { modelName, environmentLabel } = helper;
    return gt`${{ modelName }} runs on ${{ environmentLabel }}.`;
  }
  if (helper.kind === "unsupported") {
    const { environmentLabel, reason } = helper;
    return gt`${{ environmentLabel }} can’t transcribe audio locally: ${{ reason }}. Apple Speech and cloud providers still work.`;
  }
  return gt`Where your speech is turned into text.`;
}
