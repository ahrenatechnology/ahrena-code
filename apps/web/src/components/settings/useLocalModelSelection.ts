import {
  cancelEnvironmentSpeechModelDownload,
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  selectEnvironmentSpeechModel,
} from "@t3tools/client-runtime/voice-input";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import { EnvironmentId, type EnvironmentSpeechModel } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { chooseAudioDestination } from "../../speech/voiceConsent";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { readPreparedConnection } from "../../state/session";
import { toastManager } from "../ui/toast";
import type { LocalModelMessageProps } from "./LocalModelChoices";
import {
  downloadFailureReason,
  parseLocalModelValue,
  settleDownload,
  type LocalModelFailureReason,
} from "./LocalModelChoices.logic";

export interface PendingDownload {
  readonly environmentId: EnvironmentId;
  readonly modelId: string;
  readonly name: string;
  readonly size: number;
  /** What the trigger showed at the pick, `null` for `Not set`. */
  readonly previousChoice: string | null;
}

type Outcome =
  | { readonly kind: "cancelled"; readonly previousChoice: string | null }
  | {
      readonly kind: "failed";
      readonly target: PendingDownload;
      readonly reason: LocalModelFailureReason;
    };

interface Attempt {
  cancelRequested: boolean;
  /** The Builder chose a destination while it ran, which the finished download must not override. */
  superseded: boolean;
  done: boolean;
}

type CatalogModel = Pick<EnvironmentSpeechModel, "id" | "name" | "size" | "state" | "active">;

export interface LocalModelSelection {
  readonly pending: PendingDownload | null;
  readonly revision: number;
  readonly pick: (
    value: string,
    models: ReadonlyMap<string, ReadonlyArray<CatalogModel>>,
    previousChoice: string | null,
  ) => boolean;
  readonly supersede: () => void;
  readonly message: (
    models: ReadonlyArray<CatalogModel & Pick<EnvironmentSpeechModel, "downloaded">>,
  ) => LocalModelMessageProps | null;
  readonly settleInstalled: (models: ReadonlyArray<CatalogModel>) => void;
}

/** What the Builder's pick on a model of the `Transcribe with` list does. */
export function useLocalModelSelection(): LocalModelSelection {
  const gt = useGT();
  const [pending, setPending] = useState<PendingDownload | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [revision, setRevision] = useState(0);
  const attempt = useRef<Attempt>({ cancelRequested: false, superseded: false, done: true });
  /** A later `revision` tells the catalog to read again. */
  const reload = () => setRevision((current) => current + 1);

  const warn = (
    message: string,
    operation: string,
    environmentId: EnvironmentId,
    modelId: string,
    error?: unknown,
  ) =>
    console.warn(message, {
      operation,
      environmentId,
      modelId,
      ...(error === undefined ? {} : safeErrorLogAttributes(error)),
    });

  const fail = (run: Attempt, target: PendingDownload, error?: unknown) => {
    if (run.done) return;
    run.done = true;
    warn(
      "Failed to download a speech model.",
      "download-speech-model",
      target.environmentId,
      target.modelId,
      error,
    );
    toastManager.add({ type: "error", title: gt`Could not download the model` });
    setOutcome({ kind: "failed", target, reason: downloadFailureReason(error) });
    setPending(null);
    reload();
  };

  const complete = async (run: Attempt, target: PendingDownload, active: boolean) => {
    if (run.done) return;
    run.done = true;
    try {
      const prepared = readPreparedConnection(target.environmentId);
      if (!active && prepared)
        await runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, target.modelId));
    } catch (error) {
      run.done = false;
      fail(run, target, error);
      return;
    }
    if (!run.superseded)
      chooseAudioDestination({ kind: "environment", environmentId: target.environmentId });
    setPending(null);
    reload();
  };

  const settleCancelled = (run: Attempt, target: PendingDownload) => {
    if (run.done) return;
    run.done = true;
    setOutcome({ kind: "cancelled", previousChoice: target.previousChoice });
    setPending(null);
    reload();
  };

  const download = useStableCallback(async (target: PendingDownload) => {
    const prepared = readPreparedConnection(target.environmentId);
    if (!prepared) return;
    const run: Attempt = { cancelRequested: false, superseded: false, done: false };
    attempt.current = run;
    setOutcome(null);
    setPending(target);
    try {
      const response = await runEnvironmentSpeech(
        downloadEnvironmentSpeechModel(prepared, target.modelId),
      );
      const settlement = settleDownload(response, target.modelId, run.cancelRequested);
      if (settlement === "activate" || settlement === "select")
        await complete(run, target, settlement === "activate");
      else if (settlement === "cancelled") settleCancelled(run, target);
      else if (settlement === "failed") fail(run, target);
    } catch (error) {
      if (run.cancelRequested) settleCancelled(run, target);
      else fail(run, target, error);
    }
  });

  const activateModel = async (environmentId: EnvironmentId, modelId: string) => {
    const prepared = readPreparedConnection(environmentId);
    if (!prepared) return;
    setOutcome(null);
    try {
      await runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, modelId));
    } catch (error) {
      warn(
        "Failed to select a speech model.",
        "select-speech-model",
        environmentId,
        modelId,
        error,
      );
      toastManager.add({ type: "error", title: gt`Could not select the model` });
      return;
    }
    chooseAudioDestination({ kind: "environment", environmentId });
    reload();
  };

  const pick = (
    value: string,
    models: ReadonlyMap<string, ReadonlyArray<CatalogModel>>,
    previousChoice: string | null,
  ): boolean => {
    const target = parseLocalModelValue(value);
    if (!target) return false;
    const environmentId = EnvironmentId.make(target.environmentId);
    const model = models.get(environmentId)?.find((candidate) => candidate.id === target.modelId);
    if (!model || pending) return true;
    if (model.state === "installed") void activateModel(environmentId, model.id);
    else
      void download({
        environmentId,
        modelId: model.id,
        name: model.name,
        size: model.size,
        previousChoice,
      });
    return true;
  };

  const cancel = useStableCallback(async () => {
    const run = attempt.current;
    const target = pending;
    const prepared = target ? readPreparedConnection(target.environmentId) : null;
    if (!target || !prepared || run.done) return;
    run.cancelRequested = true;
    try {
      await runEnvironmentSpeech(cancelEnvironmentSpeechModelDownload(prepared, target.modelId));
      settleCancelled(run, target);
    } catch (error) {
      run.cancelRequested = false;
      warn(
        "Failed to cancel a speech model download.",
        "cancel-speech-model",
        target.environmentId,
        target.modelId,
        error,
      );
      toastManager.add({ type: "error", title: gt`Could not cancel the download` });
    }
  });

  const retry = () => {
    if (outcome?.kind === "failed") void download(outcome.target);
  };

  /** A later choice of a destination wins over a download that finishes after it. */
  const supersede = () => {
    attempt.current.superseded = true;
    setOutcome(null);
  };

  const message = (
    models: ReadonlyArray<CatalogModel & Pick<EnvironmentSpeechModel, "downloaded">>,
  ) => {
    if (pending) {
      const model = models.find((candidate) => candidate.id === pending.modelId);
      return {
        kind: "downloading",
        name: pending.name,
        size: pending.size,
        downloaded: model?.downloaded ?? 0,
        verifying: model?.state === "verifying",
        canCancel: true,
        onCancel: () => void cancel(),
      } satisfies LocalModelMessageProps;
    }
    if (outcome?.kind === "cancelled")
      return {
        kind: "cancelled",
        previousChoice: outcome.previousChoice,
      } satisfies LocalModelMessageProps;
    if (outcome?.kind === "failed")
      return {
        kind: "failed",
        name: outcome.target.name,
        reason: outcome.reason,
        previousChoice: outcome.target.previousChoice,
        onRetry: retry,
      } satisfies LocalModelMessageProps;
    return null;
  };

  /** Finishes a download the environment reports installed: the poll, not the request, sees it first when the request answers early. */
  const settleInstalled = useStableCallback((models: ReadonlyArray<CatalogModel>) => {
    if (!pending) return;
    const model = models.find((candidate) => candidate.id === pending.modelId);
    if (model?.state === "installed") void complete(attempt.current, pending, model.active);
  });

  return { pending, revision, pick, supersede, message, settleInstalled };
}

/** A one-shot read of each other environment's catalog, taken when the list opens. */
export type OtherCatalog =
  | { readonly kind: "loading" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "ready"; readonly models: ReadonlyArray<EnvironmentSpeechModel> };

export function useOtherEnvironmentCatalogs(
  environmentIds: ReadonlyArray<EnvironmentId>,
  open: boolean,
): ReadonlyMap<EnvironmentId, OtherCatalog> {
  const [catalogs, setCatalogs] = useState<ReadonlyMap<EnvironmentId, OtherCatalog>>(new Map());
  const key = environmentIds.join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the catalogs of the environments the open list shows
  useEffect(() => {
    if (!open || key === "") return;
    let cancelled = false;
    for (const environmentId of key.split("\n").map((id) => EnvironmentId.make(id))) {
      const prepared = readPreparedConnection(environmentId);
      if (!prepared) continue;
      void (async () => {
        let next: OtherCatalog;
        try {
          const status = await runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared));
          next = status.supported
            ? {
                kind: "ready",
                models: (await runEnvironmentSpeech(getEnvironmentSpeechModels(prepared, false)))
                  .models,
              }
            : { kind: "unsupported" };
        } catch (error) {
          console.warn("Failed to read a speech model catalog.", {
            operation: "read-speech-models",
            environmentId,
            ...safeErrorLogAttributes(error),
          });
          next = { kind: "unsupported" };
        }
        if (!cancelled) setCatalogs((previous) => new Map(previous).set(environmentId, next));
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [key, open]);
  return catalogs;
}
