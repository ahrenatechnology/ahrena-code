import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentSpeechModel, EnvironmentSpeechModelDownload } from "@t3tools/contracts";

import {
  activeFeaturedModel,
  downloadFailureReason,
  localModelItemView,
  localModelOptions,
  parseLocalModelValue,
  settleDownload,
} from "./LocalModelChoices.logic";

describe("localModelItemView", () => {
  it.each([
    {
      when: "the catalog is still loading",
      installed: false,
      state: { kind: "loading" },
      view: { hint: "loading", disabled: true, icon: null },
    },
    {
      when: "the host cannot run local models",
      installed: true,
      state: { kind: "unsupported" },
      view: { hint: "unsupported", disabled: true, icon: null },
    },
    {
      when: "another download runs",
      installed: true,
      state: { kind: "ready", downloading: true },
      view: { hint: "waiting", disabled: true, icon: "check" },
    },
    {
      when: "the model is not on disk and nothing runs",
      installed: false,
      state: { kind: "ready", downloading: false },
      view: { hint: "downloadable", disabled: false, icon: "download" },
    },
  ] as const)("reads the item as $view.hint when $when", ({ installed, state, view }) => {
    expect(localModelItemView({ installed }, state)).toEqual(view);
  });
});

const model = (id: string, state: EnvironmentSpeechModel["state"], active = false) => ({
  id,
  name: id,
  size: 1,
  state,
  active,
});
const WHISPER = "handy-computer/whisper-large-v3-turbo-gguf";
const NEMOTRON = "handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf";

describe("localModelOptions", () => {
  it("lists Whisper then Nemotron, marks the one on disk, and keeps the value a pick maps back from", () => {
    const options = localModelOptions("env-1", [
      model("other", "installed"),
      model(NEMOTRON, "installed"),
      model(WHISPER, "downloadable"),
    ]);
    expect(options.map(({ name, installed }) => [name, installed])).toEqual([
      [WHISPER, false],
      [NEMOTRON, true],
    ]);
    expect(parseLocalModelValue(options[1]!.value)).toEqual({
      environmentId: "env-1",
      modelId: NEMOTRON,
    });
    expect(parseLocalModelValue(JSON.stringify(["environment", "env-1"]))).toBeNull();
  });
});

describe("activeFeaturedModel", () => {
  it.each([
    {
      when: "a listed model is active",
      models: [model(WHISPER, "installed", true)],
      named: WHISPER,
    },
    {
      when: "another model is active",
      models: [model("other", "installed", true)],
      named: undefined,
    },
    {
      when: "the active model is still downloading",
      models: [model(WHISPER, "downloading", true)],
      named: undefined,
    },
  ])("names $named when $when", ({ models, named }) => {
    expect(activeFeaturedModel(models)?.id).toBe(named);
  });
});

describe("settleDownload", () => {
  // test double: only the fields settleDownload reads
  const download = (state: EnvironmentSpeechModel["state"], active: boolean, cancelled?: boolean) =>
    ({
      models: [model(WHISPER, state, active)],
      ...(cancelled ? { cancelled } : {}),
    }) as unknown as EnvironmentSpeechModelDownload;
  it.each([
    {
      when: "it finished and is active",
      response: download("installed", true),
      cancelRequested: false,
      settles: "activate",
    },
    {
      when: "it finished and is not active",
      response: download("installed", false),
      cancelRequested: false,
      settles: "select",
    },
    {
      when: "the answer still reports progress",
      response: download("downloading", false),
      cancelRequested: false,
      settles: "pending",
    },
    {
      when: "the Builder cancelled",
      response: download("downloadable", false),
      cancelRequested: true,
      settles: "cancelled",
    },
    {
      when: "the environment reports it cancelled",
      response: download("downloadable", false, true),
      cancelRequested: false,
      settles: "cancelled",
    },
    {
      when: "it ended without the model",
      response: download("downloadable", false),
      cancelRequested: false,
      settles: "failed",
    },
  ])("settles as $settles when $when", ({ response, cancelRequested, settles }) => {
    expect(settleDownload(response, WHISPER, cancelRequested)).toBe(settles);
  });
});

describe("downloadFailureReason", () => {
  it.each([
    {
      error: { _tag: "HttpClientError", message: "connect ECONNREFUSED 10.0.0.4:3773" },
      reason: "unreachable",
    },
    {
      error: { _tag: "SpeechOperationError", message: "disk /var/lib/models is full" },
      reason: "other",
    },
    { error: "boom", reason: "other" },
  ])("reads $reason without carrying the call's text", ({ error, reason }) => {
    expect(downloadFailureReason(error)).toBe(reason);
  });
});
