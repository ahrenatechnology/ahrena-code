import { CLOUD_SPEECH_LABELS } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CircleAlertIcon, MicIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useFormattingLocale } from "../i18n/I18nProvider";
import { tickTextContent } from "../lib/tickTextContent";
import { cn } from "../lib/utils";
import {
  useEnvironmentSpeechInput,
  useVoiceTranscriptionDestination,
} from "../speech/useEnvironmentSpeechInput";
import type { useMemoryProjects } from "../state/memory";
import {
  ComposerDictationLevel,
  ComposerSpeechControls,
  ComposerSpeechDownload,
  useQuietNoSpeech,
} from "./chat/ComposerSpeechButton";
import { VoiceInputErrorPill } from "./chat/VoiceInputErrorPill";
import { VoiceInputPill } from "./chat/VoiceInputPill";
import { VoiceInputSetup } from "./chat/VoiceInputSetup";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";

function formatRecordingTime(elapsedMs: number) {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Dictation for one Memory field, drawn as a small composer: the transcript on top, the voice
 * level in the middle and the mic below. Nothing reaches the field until the person confirms.
 */
export function MemoryDictationDialog({
  project,
  label,
  search,
  limit,
  apply,
  close,
}: {
  project: ReturnType<typeof useMemoryProjects>[number];
  label: string;
  search: boolean;
  limit: number;
  apply: (text: string) => void;
  close: () => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const navigate = useNavigate();
  const ownerKey = useId();
  const [text, edit] = useState("");
  const destination = useVoiceTranscriptionDestination();
  const speech = useEnvironmentSpeechInput({
    environmentId: project.environmentId,
    projectId: project.id,
    ownerKey,
    label,
    offerSetup: false,
    inlineSetup: true,
    cleanup: false,
    acceptsAudio: false,
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: edit,
  });
  const { cancel } = speech;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release recordings and retained retry audio when the scoped review closes
  useEffect(() => () => cancel(), [cancel]);
  const heardNothing = useQuietNoSpeech(speech.state, cancel);
  const { phase } = speech.state;
  const download = phase === "idle" ? (speech.download ?? null) : null;
  const recording = phase === "recording";
  const listening = recording || phase === "transcribing" || phase === "post-processing";
  const failed = phase === "error" && !heardNothing;
  const editable = phase === "idle" || phase === "error";
  const unavailable = phase === "idle" && !download && !speech.available && !speech.busyElsewhere;
  const trimmed = text.trim();
  const tooLong = trimmed.length > limit;
  const reviewing = editable && trimmed.length > 0;
  const startedAt = speech.recordingStartedAt;
  const live = speech.preview ? speech.preview.committed + speech.preview.tentative : "";
  const openVoiceSettings = () => void navigate({ to: "/settings/voice" });

  const location = destination.device
    ? gt`Transcription on this device`
    : destination.cloudProvider
      ? gt`Transcription in the cloud, with ${{ provider: CLOUD_SPEECH_LABELS[destination.cloudProvider] }}`
      : destination.clientHost || destination.localDefaultEnvironmentId
        ? gt`Transcription on this machine`
        : destination.environmentId
          ? gt`Transcription in a remote environment`
          : gt`Transcription not configured`;

  const status = recording ? (
    <>
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full bg-destructive ring-4 ring-destructive/22"
      />
      <span>{gt({ context: "voice input status" })`Recording`}</span>
      <span
        ref={tickTextContent(
          (nowMs) => formatRecordingTime(startedAt === null ? 0 : nowMs - startedAt),
          true,
        )}
        className="text-foreground tabular-nums"
      />
    </>
  ) : phase === "preparing" ? (
    gt`Starting…`
  ) : phase === "transcribing" || phase === "post-processing" ? (
    gt`Transcribing…`
  ) : unavailable ? (
    <>
      <CircleAlertIcon aria-hidden className="size-4 shrink-0" />
      <span>{gt`Voice input unavailable`}</span>
    </>
  ) : phase === "idle" && speech.busyElsewhere ? (
    gt`A recording is already in progress`
  ) : phase === "idle" && !download ? (
    reviewing ? (
      gt`Review and edit before using`
    ) : (
      gt`Tap the mic to talk`
    )
  ) : null;

  const controls = download ? (
    <ComposerSpeechDownload
      progress={download}
      onCancel={() => void speech.setup.cancelDownload()}
    />
  ) : heardNothing ? (
    <>
      <VoiceInputPill>
        <span role="status" className="px-3 text-sm text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
      <ComposerSpeechControls
        floatingStatus
        state={speech.state}
        onStart={() => void speech.start()}
        onStop={() => void speech.stop()}
        onCancel={cancel}
        onSkipPostProcessing={speech.skipPostProcessing}
      />
    </>
  ) : failed ? (
    <VoiceInputErrorPill
      error={speech.state.error}
      errorAction={speech.state.errorAction}
      errorCode={speech.state.errorCode}
      cancelShortcutLabel="Esc"
      onRetry={() => void speech.start()}
      onDismiss={cancel}
    />
  ) : unavailable ? (
    <Button type="button" size="sm-pill" variant="outline" onClick={openVoiceSettings}>
      {gt`Open voice settings`}
    </Button>
  ) : reviewing && phase === "idle" ? (
    <Button type="button" size="sm-pill" variant="ghost" onClick={() => void speech.start()}>
      <MicIcon />
      {gt`Record again`}
    </Button>
  ) : (
    <ComposerSpeechControls
      floatingStatus
      state={speech.state}
      disabled={speech.busyElsewhere}
      onStart={() => void speech.start()}
      onPrewarm={speech.prewarm}
      onStop={() => void speech.stop()}
      onCancel={cancel}
      onSkipPostProcessing={speech.skipPostProcessing}
    />
  );

  return (
    <>
      <Dialog
        open
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {project.title} · {location}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div
              className={cn(
                "rounded-2xl border bg-card px-3 pt-3 pb-2 shadow-sm",
                recording && "border-destructive/40",
                (failed || tooLong) && "border-destructive/64",
              )}
            >
              <textarea
                aria-label={gt`Transcript`}
                aria-invalid={tooLong || undefined}
                readOnly={!editable}
                rows={search ? 2 : 4}
                placeholder={
                  unavailable
                    ? gt`You can type the text here`
                    : search
                      ? gt`Say what you want to find`
                      : gt`The transcript appears here`
                }
                value={listening ? live : text}
                onChange={(event) => edit(event.target.value)}
                className={cn(
                  "field-sizing-content block max-h-64 w-full resize-none rounded-lg bg-transparent px-1 py-0.5 text-base wrap-anywhere outline-none placeholder:text-muted-foreground sm:text-sm",
                  listening && "text-muted-foreground",
                  reviewing && "px-2 py-1.5 outline-2 outline-primary/55",
                )}
              />
              {listening ? (
                <div className="my-1 flex h-8 items-center">
                  <ComposerDictationLevel ownerKey={ownerKey} live={recording} />
                </div>
              ) : null}
              <div className="mt-1 flex min-h-9 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
                  {status}
                </div>
                <div className="ms-auto flex min-w-0 items-center gap-1.5">{controls}</div>
              </div>
            </div>
            {recording ? (
              <p className="mt-2.5 px-1 text-sm text-muted-foreground">
                {gt`Esc closes the dialog and discards the recording.`}
              </p>
            ) : null}
            {failed &&
            (speech.state.errorCode === "microphone-blocked" ||
              speech.state.errorCode === "transcription-failed") ? (
              <div className="mt-2 flex items-center justify-between gap-3 ps-1 text-sm">
                {speech.state.errorCode === "microphone-blocked" ? (
                  <p className="text-destructive">
                    {gt`Allow microphone access in your browser or system settings.`}
                  </p>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="link"
                  onClick={openVoiceSettings}
                  className="ms-auto"
                >
                  {gt`Open voice settings`}
                </Button>
              </div>
            ) : null}
            {unavailable ? (
              <p className="mt-2.5 px-1 text-sm text-muted-foreground">
                {gt`Opening Voice settings leaves Memory.`}
              </p>
            ) : null}
            {tooLong ? (
              <p
                role="alert"
                className="mt-2.5 flex justify-between gap-3 px-1 text-sm text-destructive"
              >
                <span>{gt`Shorten the transcript before continuing.`}</span>
                <span className="shrink-0 tabular-nums">
                  {trimmed.length.toLocaleString(locale)} / {limit.toLocaleString(locale)}
                </span>
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={close}>{gt`Cancel`}</Button>
            <Button
              disabled={!editable || !trimmed || tooLong}
              onClick={() => {
                apply(trimmed);
                close();
              }}
            >
              {search
                ? gt({ context: "verb, runs the memory search" })`Search`
                : gt`Use transcript`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {speech.setup.open ? (
        <VoiceInputSetup
          environmentId={speech.transcriptionEnvironmentId}
          open
          step={speech.setup.step}
          status={speech.status}
          model={speech.setup.model}
          language={speech.setup.language}
          downloading={speech.setup.downloading}
          error={speech.setup.error}
          onOpenChange={speech.setup.setOpen}
          onRetryCatalog={speech.setup.retryCatalog}
          onDownload={() => void speech.setup.download()}
          onCancelDownload={() => void speech.setup.cancelDownload()}
          onStartRecording={() => void speech.setup.startRecording()}
        />
      ) : null}
    </>
  );
}
