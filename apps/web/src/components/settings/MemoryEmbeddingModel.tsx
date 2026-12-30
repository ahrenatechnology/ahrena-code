import {
  memoryEmbeddingModelBusy,
  memoryEmbeddingModelPercent,
} from "@t3tools/client-runtime/memory-embedding-model";
import { useGT } from "gt-react";
import { DownloadIcon, Trash2Icon, XIcon } from "lucide-react";
import type { MemoryEmbeddingModel } from "../../state/memory";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ModelDownloadProgress } from "./LocalModelChoices";
import { formatSize } from "./LocalModelChoices.logic";
import { SettingsRow } from "./settingsLayout";

/** The install, progress and removal of the memory engine's local embedding model. */
export function MemoryEmbeddingModelRow({
  model,
  embeddingsOn,
}: {
  model: MemoryEmbeddingModel;
  embeddingsOn: boolean;
}): React.JSX.Element {
  const gt = useGT();
  const title = gt`Local model`;
  const { status } = model;
  if (!status)
    return (
      <SettingsRow
        title={title}
        description={
          model.unreachable
            ? gt`Could not check the local model in this environment.`
            : gt`Checking the local model…`
        }
        control={model.unreachable ? <Button onClick={model.retry}>{gt`Retry`}</Button> : null}
      />
    );
  const size = formatSize(status.size);
  const busy = model.installing || memoryEmbeddingModelBusy(status);
  const reasons = {
    cancelled: gt`Install cancelled. Nothing was changed.`,
    download_failed: gt`The download failed. Check the environment's connection and try again.`,
    verification_failed: gt`The downloaded files did not match the expected model. Try again.`,
    storage_unavailable: gt`The environment could not store the model. Check its free disk space and try again.`,
    in_use: gt`Turn off local embeddings and apply before removing the model.`,
  };
  const alert = busy
    ? null
    : model.actionFailed
      ? gt`Could not reach the environment. Check the model's status before trying again.`
      : status.failure
        ? reasons[status.failure.reason]
        : null;
  const removeLabel = gt`Remove local model`;
  return (
    <SettingsRow
      title={title}
      description={
        busy
          ? gt`${{ size }} · Installing`
          : status.state !== "installed"
            ? gt`${{ size }} · Not installed`
            : embeddingsOn && model.canRemove
              ? gt`${{ size }} · Installed. Turn off local embeddings to remove it.`
              : gt`${{ size }} · Installed`
      }
      control={
        busy ? (
          model.canCancel ? (
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={gt`Cancel local model install`}
              disabled={model.acting}
              onClick={model.cancel}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null
        ) : status.state === "installed" ? (
          model.canRemove ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label={removeLabel}
                  disabled={model.acting || embeddingsOn}
                  onClick={model.remove}
                />
              }
              label={removeLabel}
            >
              <Trash2Icon />
            </SharedTooltipTrigger>
          ) : null
        ) : model.canInstall ? (
          <Button size="sm" variant="outline" disabled={model.acting} onClick={model.install}>
            <DownloadIcon />
            {gt`Install local model`}
          </Button>
        ) : null
      }
    >
      {busy ? (
        <div className="pb-2">
          <ModelDownloadProgress
            name={status.model}
            percent={memoryEmbeddingModelPercent(status)}
            verifying={status.state === "verifying"}
          />
        </div>
      ) : alert ? (
        <p role="alert" className="pb-2 text-xs text-destructive">
          {alert}
        </p>
      ) : null}
    </SettingsRow>
  );
}
