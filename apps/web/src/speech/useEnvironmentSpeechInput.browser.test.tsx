import "~/index.css";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type EnvironmentSpeechModel,
  type OwnedMemoryRequest,
  type OwnedMemoryResult,
  type ProjectId,
  type SpeechCustomWords,
  type SpeechPostProcessingOptions,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";

import { auditAccessibility } from "../../test/axe";
import { act, render, stubGlobal } from "../../test/render";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { toastManager } from "../components/ui/toast";
import { VoiceInputSetup } from "../components/chat/VoiceInputSetup";
import { createBrowserPcmCapture } from "./browserPcmCapture";
import { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import { useEnvironmentSpeechInput } from "./useEnvironmentSpeechInput";
import {
  chooseAudioDestination,
  chooseTranscriptCleanup,
  bindAudioGrant,
  pendingCloudAudioChoice,
} from "./voiceConsent";
import { writeBrowserClientSettings } from "../clientPersistenceStorage";
import { SidebarProvider } from "../components/ui/sidebar";
import { useVoiceRecordingInto } from "./voiceInputSession";

const mocks = vi.hoisted(() => ({
  voice: undefined as unknown as ReturnType<typeof useEnvironmentSpeechInput>,
  settings: {} as Record<string, unknown>,
  connected: new Set<string>(),
  voiceCapable: new Set<string>(),
  cloudVoiceCapable: new Set<string>(),
  canDictate: new Set<string>(),
  prepared: new Map<string, unknown>(),
  primaryEnvironmentId: "primary-env",
  statusRequests: [] as string[],
  statusUnavailable: false,
  statusTier: "accelerated" as "cpu" | "accelerated",
  modelState: "ready" as "ready" | "missing-model",
  statusModelId: "test-model",
  models: [] as EnvironmentSpeechModel[],
  catalogOffline: false,
  download: vi.fn<(modelId: string) => Promise<boolean | void>>(),
  selected: [] as string[],
  selectionFails: false,
  platforms: [] as string[],
  microphoneRequests: [] as string[],
  transcribeCalls: [] as string[],
  cleanupCalls: [] as string[],
  cleanupDraft: vi.fn(),
  cleanupOptions: [] as SpeechPostProcessingOptions[],
  recordingOptions: [] as SpeechTranscriptionOptions[],
  projectWords: {} as Record<string, SpeechCustomWords>,
  transcripts: [] as Array<string | Error>,
  committed: vi.fn(),
  draft: "",
  appleSpeech: false,
  storedDraft: "" as string | null,
  renders: 0,
  onLevel: undefined as ((level: number) => void) | undefined,
  submit: vi.fn<(text: string) => void | false | Promise<unknown>>(),
}));

vi.mock("../components/sidebar/mainAppLocation", () => ({
  useNavigateToMainApp: () => vi.fn(),
  useCloseAppModal: () => () => Promise.resolve(),
}));
vi.mock("../state/session", () => ({
  useEnvironmentScope: (id: string) => mocks.canDictate.has(id),
  usePreparedConnection: (environmentId: string | null) => {
    if (!environmentId || !mocks.connected.has(environmentId)) return Option.none();
    let prepared = mocks.prepared.get(environmentId);
    if (!prepared) {
      prepared = { environmentId, label: environmentId };
      mocks.prepared.set(environmentId, prepared);
    }
    return Option.some(prepared);
  },
}));
vi.mock("../state/clientHostEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  const notHost = Atom.make(false);
  return { useIsClientHostEnvironment: () => false, clientHostEnvironmentAtom: () => notHost };
});
vi.mock("../state/environments", () => ({
  usePrimaryEnvironmentId: () => mocks.primaryEnvironmentId,
  useEnvironments: () => ({ environments: [] }),
}));
vi.mock("../state/server", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const status = Atom.make(AsyncResult.initial());
  const config = Atom.make(null);
  return {
    serverEnvironment: { ownedMemoryStatus: () => status, configValueAtom: () => config },
    themeServerEnvironmentThemesAtom: Atom.make([]),
  };
});
vi.mock("../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentPresentations: {
      presentationsAtom: Atom.make(new Map()),
      presentationAtom: (environmentId: string) =>
        Atom.make(
          mocks.connected.has(environmentId)
            ? {
                entry: { target: { label: environmentId } },
                serverConfig: {
                  environment: {
                    capabilities: {
                      voiceTranscription: mocks.voiceCapable.has(environmentId),
                      cloudVoiceTranscription: mocks.cloudVoiceCapable.has(environmentId),
                    },
                  },
                },
              }
            : null,
        ),
    },
  };
});
vi.mock("../hooks/useSettings", () => ({
  updateClientSettings: vi.fn(),
  getClientSettings: () => ({ ...DEFAULT_CLIENT_SETTINGS, ...mocks.settings }),
  isClientSettingsHydrated: () => true,
  useClientSettingsHydrated: () => true,
  useClientSettings: (selector?: (settings: Record<string, unknown>) => unknown) => {
    const settings = { ...DEFAULT_CLIENT_SETTINGS, ...mocks.settings };
    return selector ? selector(settings) : settings;
  },
  readEnvironmentSettings: (environmentId: string) => ({
    ...DEFAULT_CLIENT_SETTINGS,
    ...mocks.settings,
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: Object.fromEntries(
      Object.entries(environmentId === THREAD_ENV ? mocks.projectWords : {}).map(
        ([projectId, words]) => [projectId, { speechProjectCustomWords: words }],
      ),
    ),
  }),
  useEnvironmentSettings: (
    environmentId: string,
    selector: (settings: Record<string, unknown>) => unknown,
  ) =>
    selector({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: Object.fromEntries(
        Object.entries(environmentId === THREAD_ENV ? mocks.projectWords : {}).map(
          ([projectId, words]) => [projectId, { speechProjectCustomWords: words }],
        ),
      ),
    }),
}));
vi.mock("./runEnvironmentSpeech", () => ({ runEnvironmentSpeech: Effect.runPromise }));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("@t3tools/client-runtime/voice-input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/voice-input")>()),
  getEnvironmentSpeechStatus: (prepared: PreparedConnection) =>
    Effect.sync(() => {
      mocks.statusRequests.push(prepared.environmentId);
      if (mocks.statusUnavailable) throw new Error("Temporarily offline");
      return {
        supported: true,
        state: mocks.modelState,
        modelId: mocks.statusModelId,
        model: "Test",
        size: 1,
        supportsStreaming: false,
        supportsTranslation: false,
        acceleration: "auto",
        benchmarkTier: mocks.statusTier,
        modelUnloadTimeout: "min_15",
        gpuDevices: [],
      };
    }),
  downloadEnvironmentSpeechModel: (_prepared: PreparedConnection, modelId: string) =>
    Effect.promise(async () => {
      const cancelled = await mocks.download(modelId);
      return { models: mocks.models, cancelled: cancelled ?? false };
    }),
  selectEnvironmentSpeechModel: (_prepared: PreparedConnection, modelId: string) =>
    Effect.sync(() => {
      mocks.selected.push(modelId);
      if (mocks.selectionFails) throw new Error("selection failed");
      mocks.statusModelId = modelId;
      return { models: mocks.models };
    }),
  getEnvironmentSpeechModels: vi.fn((_prepared: PreparedConnection, includeBenchmarks = false) =>
    Effect.sync(() => {
      if (mocks.catalogOffline) throw new Error("Catalog offline");
      return {
        models: mocks.models.map(({ benchmark, ...model }) =>
          includeBenchmarks ? { ...model, ...(benchmark ? { benchmark } : {}) } : model,
        ),
      };
    }),
  ),
  postProcessEnvironmentTranscript: (
    prepared: PreparedConnection,
    transcript: string,
    draft: unknown,
    options: SpeechPostProcessingOptions,
  ) =>
    Effect.sync(() => {
      mocks.cleanupCalls.push(prepared.environmentId);
      mocks.cleanupDraft(draft);
      mocks.cleanupOptions.push(options);
      return { text: `Cleaned ${transcript}` };
    }),
}));
vi.mock("./appleSpeech", () => ({
  useAppleSpeechLocales: () => (mocks.appleSpeech ? ["en-US"] : []),
}));
vi.mock("./browserVoiceInput", () => ({
  createAppleSpeechVoiceInputPlatform: (
    input: Omit<Parameters<typeof createBrowserVoiceInputPlatform>[0], "prepared">,
  ) => mockPlatform("apple-speech", input),
  createBrowserVoiceInputPlatform: vi.fn(
    (input: Parameters<typeof createBrowserVoiceInputPlatform>[0]) =>
      mockPlatform(input.prepared.environmentId, input),
  ),
}));

function mockPlatform(
  environmentId: string,
  input: Omit<Parameters<typeof createBrowserVoiceInputPlatform>[0], "prepared">,
) {
  mocks.platforms.push(environmentId);
  mocks.onLevel = input.onLevel;
  return {
    recorder: {
      uri: `blob:${environmentId}`,
      prepareToRecordAsync: async () => {
        mocks.microphoneRequests.push(environmentId);
      },
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => {
        mocks.recordingOptions.push(input.getTranscriptionOptions());
        return {
          locale: "en",
          transcribe: async () => {
            mocks.transcribeCalls.push(
              input.cloudProvider
                ? `${[input.cloudProvider, (input as { cloudModel?: string }).cloudModel].filter(Boolean).join(":")} via ${environmentId}`
                : environmentId,
            );
            const next = mocks.transcripts.shift() ?? "dictated";
            if (next instanceof Error) throw next;
            return next;
          },
        };
      },
    },
    cancelRecording() {},
    deleteRecording() {},
  };
}

const THREAD_ENV = "thread-env";

function setup(options: { readonly destination?: string | null } = {}) {
  mocks.settings = {};
  setDestination(options.destination ?? null);
  if (!options.destination) localStorage.removeItem("t3code:voice-audio-grant:v1");
  chooseTranscriptCleanup(false);
  mocks.primaryEnvironmentId = "primary-env";
  mocks.connected = new Set(["primary-env", THREAD_ENV, "env-a", "env-b"]);
  mocks.voiceCapable = new Set(["primary-env", THREAD_ENV, "env-a", "env-b"]);
  mocks.cloudVoiceCapable.clear();
  mocks.canDictate = new Set(mocks.voiceCapable);
  mocks.prepared.clear();
  mocks.statusRequests = [];
  mocks.statusUnavailable = false;
  mocks.modelState = "ready";
  mocks.statusTier = "accelerated";
  mocks.statusModelId = "test-model";
  mocks.models = [];
  mocks.catalogOffline = false;
  mocks.download.mockReset();
  mocks.selected = [];
  mocks.selectionFails = false;
  mocks.platforms = [];
  mocks.microphoneRequests = [];
  mocks.transcribeCalls = [];
  mocks.cleanupCalls = [];
  mocks.cleanupDraft.mockClear();
  mocks.cleanupOptions = [];
  mocks.recordingOptions = [];
  mocks.projectWords = {};
  mocks.transcripts = [];
  mocks.committed.mockClear();
  mocks.draft = "";
  mocks.appleSpeech = false;
  mocks.storedDraft = "";
  mocks.submit.mockReset();
}

function setDestination(environmentId: string | null) {
  chooseAudioDestination(
    environmentId ? { kind: "environment", environmentId: environmentId as EnvironmentId } : null,
  );
}

function Probe(props: {
  readonly projectId?: string;
  readonly projectName?: string;
  readonly cleanup?: boolean;
  readonly showWizard?: boolean;
  readonly ownerKey?: string;
  readonly persistent?: boolean;
  readonly acceptsAudio?: boolean;
}) {
  const value = useEnvironmentSpeechInput({
    environmentId: THREAD_ENV as EnvironmentId,
    projectId: props.projectId as ProjectId | undefined,
    projectName: props.projectName,
    cleanup: props.cleanup,
    ownerKey: props.ownerKey ?? "draft",
    acceptsAudio: props.acceptsAudio === true,
    attachAudio: mocks.committed,
    persistentDraft: props.persistent
      ? {
          readStoredText: () => mocks.storedDraft,
          commitStoredText: (text) => {
            mocks.storedDraft = text;
          },
          open: () => {},
          submit: mocks.submit,
        }
      : undefined,
    readDraft: () => ({
      text: mocks.draft,
      selection: { start: mocks.draft.length, end: mocks.draft.length },
    }),
    commitDraft: mocks.committed,
  });
  useLayoutEffect(() => {
    mocks.voice = value;
    mocks.renders++;
  });
  return props.showWizard ? (
    <VoiceInputSetup
      {...value.setup}
      environmentId={value.transcriptionEnvironmentId}
      status={value.status}
      onOpenChange={value.setup.setOpen}
      onRetryCatalog={value.setup.retryCatalog}
      onDownload={value.setup.download}
      onCancelDownload={value.setup.cancelDownload}
      onStartRecording={value.setup.startRecording}
    />
  ) : null;
}

function expectNoAudioSent() {
  expect(mocks.platforms).toEqual([]);
  expect(mocks.microphoneRequests).toEqual([]);
  expect(mocks.transcribeCalls).toEqual([]);
  expect(mocks.statusRequests).toEqual([]);
}

it.each([["nothing is configured", {}]])(
  "opens destination setup without sending audio when %s",
  async (_, legacy) => {
    setup();
    mocks.settings = { ...legacy, speechSilenceFiltering: true };
    await using screen = await render(<Probe />);
    // The composer mic and the dictation shortcut both gate on this.
    expect(mocks.voice.available).toBe(true);
    await act(() => mocks.voice.start());
    expect(screen.router?.state.location).toMatchObject({
      pathname: "/settings/voice",
      hash: "voice-transcription-destination",
    });
    expectNoAudioSent();
    expect(mocks.committed).not.toHaveBeenCalled();
    expect(mocks.voice.state.phase).toBe("idle");
    expect(mocks.voice.transcriptionEnvironmentId).toBeNull();
    expect(localStorage.getItem("t3code:voice-audio-grant:v1")).toBeNull();
  },
);

it.each([true])(
  "sends audio with silence filtering %s only to the chosen environment",
  async (speechSilenceFiltering) => {
    setup({ destination: "env-a" });
    mocks.settings = { speechSilenceFiltering };
    await using _screen = await render(<Probe />);
    expect(mocks.voice.transcriptionEnvironmentId).toBe("env-a");
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    await act(() => mocks.voice.stop());
    expect(
      new Set([...mocks.platforms, ...mocks.microphoneRequests, ...mocks.transcribeCalls]),
    ).toEqual(new Set(["env-a"]));
    expect(mocks.statusRequests.every((id) => id === "env-a")).toBe(true);
    expect(mocks.recordingOptions[0]?.speechSilenceFiltering).toBe(speechSilenceFiltering);
    // Cleanup is a separate opt-in and stays off by default.
    expect(mocks.cleanupCalls).toEqual([]);
    expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("dictated", expect.anything());
  },
);

it.each([
  ["is disconnected", () => mocks.connected.delete("env-a")],
  ["cannot operate", () => mocks.canDictate.delete("env-a")],
])(
  "does not fall back to another environment when the chosen one %s",
  async (_, breakDestination) => {
    setup({ destination: "env-a" });
    breakDestination();
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expectNoAudioSent();
    expect(mocks.voice.available).toBe(false);
  },
);

it.each([["revoked", null]])(
  "abandons an in-progress recording when consent is %s",
  async (_, next) => {
    setup({ destination: "env-a" });
    await using screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    setDestination(next);
    await screen.rerender(<Probe />);
    if (next === null) expect(mocks.voice.available).toBe(false);
    expect(mocks.voice.state.phase).toBe("idle");
    await act(() => mocks.voice.stop());
    expect(mocks.transcribeCalls).toEqual([]);
    expect(mocks.committed).not.toHaveBeenCalled();
  },
);

it.each([true])(
  "transcribes on this Mac with Apple Speech, never an environment, when available is %s",
  async (available) => {
    setup();
    mocks.appleSpeech = available;
    chooseAudioDestination({ kind: "device" });
    await using _screen = await render(<Probe />);
    expect(mocks.voice.transcriptionEnvironmentId).toBeNull();
    expect(mocks.voice.available).toBe(available);
    await act(() => mocks.voice.start());
    if (!available) {
      expectNoAudioSent();
      return;
    }
    await act(() => mocks.voice.stop());
    expect(new Set([...mocks.platforms, ...mocks.transcribeCalls])).toEqual(
      new Set(["apple-speech"]),
    );
    expect(mocks.statusRequests).toEqual([]);
    expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("dictated", expect.anything());
  },
);

it.each([["a stored thread draft keeps recording into it", true, false]])(
  "when the editor switches owner mid-recording, %s",
  async (_name, persistent, onDevice) => {
    setup({ destination: "env-a" });
    if (onDevice) {
      mocks.appleSpeech = true;
      chooseAudioDestination({ kind: "device" });
    }
    mocks.storedDraft = "Earlier text";
    const view = (ownerKey: string) => (
      <>
        <Probe ownerKey={ownerKey} persistent={persistent} />
        <GlobalVoiceInputIndicator />
      </>
    );
    await using screen = await render(view("thread-a"));
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    // The indicator stays away while the recording's own editor is on screen.
    expect(page.getByRole("button", { name: "Stop voice input" }).query()).toBeNull();

    await screen.rerender(view("thread-b"));
    // One microphone: thread-b cannot start its own recording while thread-a's runs.
    expect(mocks.voice.available).toBe(!persistent);
    if (!persistent) {
      await expect
        .element(page.getByRole("button", { name: "Stop voice input" }))
        .not.toBeInTheDocument();
      expect(mocks.transcribeCalls).toEqual([]);
      expect(mocks.storedDraft).toBe("Earlier text");
      return;
    }
    await page.getByRole("button", { name: "Stop voice input" }).click();

    await vi.waitFor(() => expect(mocks.storedDraft).toBe("Earlier text dictated"));
    expect(mocks.transcribeCalls).toEqual([onDevice ? "apple-speech" : "env-a"]);
    expect(mocks.committed).not.toHaveBeenCalled();
  },
);

function catalogModel(
  id: string,
  languages: readonly string[],
  recommended: boolean,
  errorPercent = 4,
): EnvironmentSpeechModel {
  return {
    id,
    name: id,
    description: "",
    size: 1,
    languages,
    accuracy: 0,
    speed: 0,
    recommended,
    benchmark: {
      accuracy: Object.fromEntries(
        languages.map((language) => [language, { grade: "A", errorPercent }]),
      ),
      secondsPer30s: { accelerated: 2, cpu: 3 },
    },
    supportsStreaming: false,
    supportsLanguageDetection: languages.length > 1,
    supportsTranslation: false,
    active: false,
    state: "downloadable",
  };
}

it.each([["the browser prefers German", ["de-DE"], undefined, "auto", "accelerated"]])(
  "offers and downloads a German-capable model when %s",
  async (_, languages, bridge, speechLanguage, tier) => {
    setup({ destination: "env-a" });
    mocks.settings = { speechLanguage };
    mocks.statusTier = tier as "cpu" | "accelerated";
    using _languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
    using _bridge = stubGlobal("desktopBridge", bridge);
    const englishDefault = "handy-computer/parakeet-unified-en-0.6b-gguf";
    const german = "handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf";
    mocks.modelState = "missing-model";
    mocks.statusModelId = englishDefault;
    mocks.models = [
      { ...catalogModel(englishDefault, ["en"], true), active: true },
      catalogModel("handy-computer/canary-180m-flash-gguf", ["en", "de", "es", "fr"], true),
      {
        ...catalogModel(german, ["en", "de", "fr"], false, 2),
        benchmark: {
          accuracy: { de: { grade: "A", errorPercent: 2 } },
          secondsPer30s: { cpu: 20, accelerated: 2 },
        },
      },
    ];
    mocks.download.mockResolvedValue(undefined);
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.setup.open).toBe(true);
    await act(() => mocks.voice.setup.download());
    const expected = tier === "cpu" ? "handy-computer/canary-180m-flash-gguf" : german;
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith(expected);
    expect(mocks.voice.setup.model?.id).toBe(expected);
    expect(mocks.voice.setup.model?.recommended).toBe(true);
  },
);

it.each([
  [
    "selects the offered model once its download installed it",
    "installed",
    ["german"],
    null,
    false,
    "english",
  ],
] as const)("%s", async (_, landedState, selected, error, cancelled, initialModelId) => {
  setup({ destination: "env-a" });
  using _languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(["de-DE"]);
  mocks.selectionFails = error !== null && !cancelled;
  mocks.modelState = "missing-model";
  mocks.statusModelId = initialModelId;
  mocks.models = [catalogModel("english", ["en"], true), catalogModel("german", ["de"], true)];
  mocks.download.mockImplementation(async () => {
    mocks.models = [
      { ...mocks.models[0]!, state: "installed", active: true },
      { ...mocks.models[1]!, state: landedState, active: false },
    ];
    mocks.statusModelId = "english";
    mocks.modelState = "ready";
    mocks.statusTier = "accelerated";
    return cancelled;
  });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.setup.language).toBe("de");
  await act(() => mocks.voice.setup.download());
  expect(mocks.selected).toEqual(selected);
  expect(mocks.voice.setup.error).toBe(error);
  expect(mocks.voice.setup.downloading).toBe(false);
  expect(mocks.voice.setup.step).toBe(landedState === "installed" && !error ? 1 : 0);
});

it("reopens setup on a running download without abandoning it", async () => {
  setup({ destination: "env-a" });
  mocks.modelState = "missing-model";
  mocks.statusModelId = "english";
  mocks.models = [catalogModel("english", ["en"], true)];
  let finish = () => {};
  mocks.download.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          mocks.models = [{ ...mocks.models[0]!, state: "installed", active: true }];
          mocks.modelState = "ready";
          resolve();
        };
      }),
  );
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  const download = mocks.voice.setup.download();
  await vi.waitFor(() => expect(mocks.voice.setup.downloading).toBe(true));
  await act(() => mocks.voice.setup.setOpen(false));
  await act(() => mocks.voice.start());
  expect(mocks.voice.setup.open).toBe(true);
  expect(mocks.voice.setup.downloading).toBe(true);
  expect(mocks.voice.setup.model?.id).toBe("english");
  await act(async () => {
    finish();
    await download;
  });
  await vi.waitFor(() => expect(mocks.voice.setup.step).toBe(1));
  expect(mocks.download).toHaveBeenCalledOnce();
  expect(mocks.voice.setup.downloading).toBe(false);
});

it("revokes across windows even before the storage event and survives stale preference writes", async () => {
  setup({ destination: "env-a" });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  const other = document.createElement("iframe");
  document.body.append(other);
  try {
    const storage = other.contentWindow!.localStorage;
    const key = "t3code:voice-audio-grant:v1";
    const grant = JSON.parse(storage.getItem(key)!) as { id: string };
    const canSend = bindAudioGrant(grant.id);
    expect(canSend()).toBe(true);
    const saved = pendingCloudAudioChoice({
      kind: "cloud",
      provider: "openai",
      environmentId: EnvironmentId.make("env-a"),
    });
    expect(canSend()).toBe(true);
    storage.removeItem(key);
    saved();
    expect(storage.getItem(key)).toBeNull();
    expect(canSend()).toBe(false);
    writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, wordWrap: false });
    await vi.waitFor(() => expect(mocks.voice.transcriptionEnvironmentId).toBeNull());
    expect(mocks.voice.state.phase).toBe("idle");
    await act(() => mocks.voice.stop());
    expect(mocks.transcribeCalls).toEqual([]);
    setDestination("env-a");
    expect(canSend()).toBe(false);
  } finally {
    other.remove();
  }
});

it("sends audio to OpenRouter only under a device grant naming the exact model", async () => {
  setup();
  mocks.cloudVoiceCapable.add("env-b");
  const key = "t3code:voice-audio-grant:v1";
  const destination = { kind: "cloud", environmentId: "env-b", provider: "openrouter" };
  window.localStorage.setItem(key, JSON.stringify({ id: "no-model", destination }));
  {
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expectNoAudioSent();
  }
  const model = "acme/transcribe-1";
  window.localStorage.setItem(
    key,
    JSON.stringify({ id: "model", destination: { ...destination, model } }),
  );
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  await act(() => mocks.voice.stop());
  expect(mocks.transcribeCalls).toEqual([`openrouter:${model} via env-b`]);
  expect(mocks.statusRequests).toEqual([]);
});

it("cleans text on a cloud-only draft environment only while cleanup is separately enabled", async () => {
  setup({ destination: "env-a" });
  mocks.voiceCapable.delete(THREAD_ENV);
  mocks.cloudVoiceCapable.add(THREAD_ENV);
  chooseTranscriptCleanup(true);
  const nearby = "x".repeat(1_024);
  mocks.draft = "unrelated private paragraph " + nearby;
  await using screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  await act(() => mocks.voice.stop());
  expect(mocks.transcribeCalls).toEqual(["env-a"]);
  expect(mocks.cleanupCalls).toEqual([THREAD_ENV]);
  expect(mocks.cleanupDraft).toHaveBeenCalledExactlyOnceWith({
    text: nearby,
    selection: { start: nearby.length, end: nearby.length },
  });
  expect(mocks.committed).toHaveBeenCalledExactlyOnceWith(
    mocks.draft + " Cleaned dictated",
    expect.anything(),
  );

  await act(() => mocks.voice.start());
  chooseTranscriptCleanup(false);
  await screen.rerender(<Probe />);
  await act(() => mocks.voice.stop());
  expect(mocks.cleanupCalls).toHaveLength(1);
});

it("keeps a raw recording when the transcription connection changes", async () => {
  setup({ destination: "env-a" });
  const key = "t3code:voice-raw-audio:v1";
  localStorage.setItem(key, "true");
  try {
    await using screen = await render(<Probe acceptsAudio />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    mocks.connected.delete("env-a");
    await screen.rerender(<Probe acceptsAudio />);
    expect(mocks.voice.state.phase).toBe("recording");
    mocks.connected.add("env-a");
    mocks.prepared.delete("env-a");
    await screen.rerender(<Probe acceptsAudio />);
    expect(mocks.voice.state.phase).toBe("recording");
    using _fetch = stubGlobal("fetch", async () => {
      throw new Error("Recording unavailable");
    });
    await act(() => mocks.voice.stop());
    expect(mocks.voice.state.errorCode).toBe("finish-failed");
    expect(mocks.transcribeCalls).toEqual([]);
    setDestination("env-b");
    await screen.rerender(<Probe />);
    expect(mocks.voice.state.phase).toBe("error");
    await act(() => mocks.voice.start());
    await act(() => mocks.voice.stop());
    expect(mocks.transcribeCalls).toEqual(["env-b"]);
  } finally {
    localStorage.removeItem(key);
  }
});

it("does not re-render the recording editor for microphone levels", async () => {
  setup({ destination: THREAD_ENV });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  const renders = mocks.renders;
  expect(mocks.onLevel).toBeDefined();
  await act(() => {
    for (let tick = 0; tick < 5; tick++) mocks.onLevel?.(tick / 5);
  });
  expect(mocks.renders).toBe(renders);
});

it("retries the saved dictation after switching to an audio model", async () => {
  setup({ destination: "env-a" });
  mocks.transcripts = [new Error("Offline"), "recovered"];
  const key = "t3code:voice-raw-audio:v1";
  localStorage.setItem(key, "true");
  try {
    await using screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    await act(() => mocks.voice.stop());
    expect(mocks.voice.state.errorCode).toBe("transcription-failed");
    await screen.rerender(<Probe acceptsAudio />);
    await act(() => mocks.voice.start());
    expect(mocks.microphoneRequests).toHaveLength(1);
    expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("recovered", expect.anything());
    expect(mocks.voice.rawAudio).toBe(true);
  } finally {
    localStorage.removeItem(key);
  }
});

it("delivers a queued submission for a persistent draft after switching owners", async () => {
  setup({ destination: "env-a" });
  const staleSubmit = vi.fn();
  const submit = vi.fn();
  await using screen = await render(<Probe ownerKey="thread-a" persistent />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  await act(async () => {
    mocks.voice.submitAfterDictation(staleSubmit);
    mocks.voice.submitAfterDictation(submit);
    await screen.rerender(<Probe ownerKey="thread-b" persistent />);
  });
  await vi.waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith("dictated"));
  expect(staleSubmit).not.toHaveBeenCalled();
  expect(mocks.storedDraft).toBe("dictated");
});

it("cancels a persistent recording immediately on owner switch when the stored draft is gone", async () => {
  setup({ destination: "env-a" });
  await using screen = await render(<Probe ownerKey="thread-a" persistent />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  mocks.storedDraft = null;
  await screen.rerender(<Probe ownerKey="thread-b" persistent />);
  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("idle"));
  expect(mocks.transcribeCalls).toEqual([]);
});

it("keeps a raw recording in its thread draft while a question prompt takes the composer", async () => {
  setup({ destination: "env-a" });
  const key = "t3code:voice-raw-audio:v1";
  localStorage.setItem(key, "true");
  try {
    // ChatComposer switches the owner to the question and turns raw audio off while a prompt is open.
    await using screen = await render(<Probe ownerKey="thread-draft" persistent acceptsAudio />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    await screen.rerender(<Probe ownerKey="question:request-1:q1" persistent />);
    expect(mocks.committed).not.toHaveBeenCalled();
    await screen.rerender(<Probe ownerKey="thread-draft" persistent acceptsAudio />);
    expect(mocks.voice.state.phase).toBe("recording");
    using _fetch = stubGlobal("fetch", async () => new Response(new Float32Array(160).buffer));
    await act(() => mocks.voice.stop());
    await vi.waitFor(() => expect(mocks.committed).toHaveBeenCalledOnce());
    expect(mocks.transcribeCalls).toEqual([]);
  } finally {
    localStorage.removeItem(key);
  }
});

async function otherMemory(action: OwnedMemoryRequest["action"]): Promise<OwnedMemoryResult> {
  if (action.kind === "overview")
    return { status: "overview", pages: 0, versions: 0, sessions: 0, observations: 0 };
  if (action.kind === "knowledgeSources") return { status: "knowledgeSources", sources: [] };
  return { status: "hits", hits: [] };
}

function RecordingMarks() {
  return (
    <>
      <output data-testid="mark-a">{String(useVoiceRecordingInto("thread-a"))}</output>
      <output data-testid="mark-b">{String(useVoiceRecordingInto("thread-b"))}</output>
      <output data-testid="mark-none">{String(useVoiceRecordingInto(null))}</output>
    </>
  );
}

it("reports a recording only to the draft it records into, until it ends", async () => {
  setup({ destination: "env-a" });
  await using screen = await render(
    <>
      <Probe ownerKey="thread-a" persistent />
      <RecordingMarks />
    </>,
  );
  const marks = () => [
    screen.getByTestId("mark-a").element().textContent,
    screen.getByTestId("mark-b").element().textContent,
  ];
  expect(marks()).toEqual(["false", "false"]);
  await act(() => mocks.voice.start());
  expect(marks()).toEqual(["true", "false"]);
  expect(screen.getByTestId("mark-none").element().textContent).toBe("false");
  await act(() => mocks.voice.stop());
  await vi.waitFor(() => expect(marks()).toEqual(["false", "false"]));
});

async function recordIntoOffscreenThread(finishAndSendEnabled = true) {
  setup({ destination: "env-a" });
  mocks.settings = { voiceFinishAndSendEnabled: finishAndSendEnabled };
  mocks.storedDraft = "Earlier text";
  const view = (ownerKey: string) => (
    <>
      <Probe ownerKey={ownerKey} persistent />
      <GlobalVoiceInputIndicator />
    </>
  );
  const screen = await render(view("thread-a"));
  await act(() => mocks.voice.start());
  await screen.rerender(view("thread-b"));
  return screen;
}

it("sends the dictated text through the origin thread's own send once the transcript lands", async () => {
  await using _screen = await recordIntoOffscreenThread();
  await page.getByRole("button", { name: "Finish and send" }).click();
  await vi.waitFor(() =>
    expect(mocks.submit).toHaveBeenCalledExactlyOnceWith("Earlier text dictated"),
  );
  expect(mocks.storedDraft).toBe("Earlier text dictated");
});

it("offers only Stop on the floating pill while Finish and send from anywhere is off", async () => {
  await using _screen = await recordIntoOffscreenThread(false);
  await expect.element(page.getByRole("button", { name: "Stop voice input" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Finish and send" }))
    .not.toBeInTheDocument();
});

it("sends nothing when no speech was transcribed", async () => {
  await using _screen = await recordIntoOffscreenThread();
  mocks.transcripts = ["   "];
  await page.getByRole("button", { name: "Finish and send" }).click();
  await expect.element(page.getByText("No speech heard")).toBeVisible();
  expect(mocks.submit).not.toHaveBeenCalled();
  expect(mocks.storedDraft).toBe("Earlier text");
});

it("keeps the dictated text in the draft and reports it when the send rejects", async () => {
  await using _screen = await recordIntoOffscreenThread();
  mocks.submit.mockRejectedValue(new Error("offline"));
  await page.getByRole("button", { name: "Finish and send" }).click();
  await vi.waitFor(() =>
    expect(vi.mocked(toastManager.add)).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" }),
    ),
  );
  expect(mocks.storedDraft).toBe("Earlier text dictated");
});

it("reports it when the origin thread declines to send", async () => {
  await using _screen = await recordIntoOffscreenThread();
  mocks.submit.mockReturnValue(false);
  await page.getByRole("button", { name: "Finish and send" }).click();
  await vi.waitFor(() =>
    expect(vi.mocked(toastManager.add)).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" }),
    ),
  );
});

const memorySearch = vi.hoisted(() => vi.fn());
vi.mock("../state/entities", () => ({ useThreadShell: () => null, useProjects: () => [] }));
vi.mock("../state/memory", () => ({
  useMemoryProjects: () => [
    { environmentId: THREAD_ENV, id: "orbit", title: "Orbit", label: "Synthetic" },
    { environmentId: "env-other", id: "orbit", title: "Orbit", label: "Other" },
  ],
  useMemory: ({ environmentId }: { environmentId: string }) => ({
    allowed: true,
    connected: true,
    session: "test",
    request: environmentId === "env-other" ? otherMemory : memorySearch,
  }),
  reportMemoryFailure: vi.fn(),
}));

it("#780/AC-2 #1031/AC-2 #1031/AC-3 #1031/AC-4 dictates like the composer and searches only after review", async () => {
  setup({ destination: "env-a" });
  memorySearch
    .mockReset()
    .mockImplementation(async ({ kind }) =>
      kind === "overview"
        ? { status: "overview", pages: 0, versions: 0, sessions: 0, observations: 0 }
        : { status: "hits", hits: [] },
    );
  const { MemoryWorkspace } = await import("../components/MemoryWorkspace");
  const context = new AudioContext();
  await using _cleanup = { [Symbol.asyncDispose]: () => context.close() };
  const tone = context.createOscillator();
  const tracks: MediaStreamTrack[] = [];
  using microphone = vi
    .spyOn(navigator.mediaDevices, "getUserMedia")
    .mockImplementation(async () => {
      const sink = context.createMediaStreamDestination();
      tone.connect(sink);
      tracks.push(...sink.stream.getAudioTracks());
      return sink.stream;
    });
  tone.start();
  const transcribe = vi.fn(async (uri: string) => {
    const pcm = new Float32Array(await (await fetch(uri)).arrayBuffer());
    expect(pcm.some((sample) => Math.abs(sample) > 0.01)).toBe(true);
    return "synthetic orbit";
  });
  using revoke = vi.spyOn(URL, "revokeObjectURL");
  let signal = Promise.withResolvers<void>();
  await vi.mocked(createBrowserVoiceInputPlatform).withImplementation(
    (input) =>
      createBrowserPcmCapture(
        {
          getMicrophoneId: () => "",
          onError: input.onError,
          onLevel: (level) => {
            if (level > 0) signal.resolve();
            input.onLevel(level);
          },
        },
        async () => ({ locale: "en", transcribe }),
      ),
    async () => {
      await using _screen = await render(
        <SidebarProvider>
          <MemoryWorkspace />
        </SidebarProvider>,
      );
      const dialog = page.getByRole("dialog", { name: "Dictate search" });
      const begin = async () => {
        signal = Promise.withResolvers<void>();
        await page.getByRole("button", { name: "Dictate search" }).click();
        await context.resume();
        await dialog.getByRole("button", { name: "Start voice input" }).click();
        await expect
          .element(dialog.getByRole("button", { name: "Stop voice input" }))
          .toBeVisible();
        await signal.promise;
      };
      await begin();
      // While recording: indicator, elapsed time and the composer's level line.
      const recording = dialog.element();
      expect.soft(recording.textContent).toContain("Recording");
      expect.soft(recording.textContent).toMatch(/\d:\d\d/);
      expect.soft(recording.querySelector("canvas")).not.toBeNull();
      // Transcription location in words, never an environment name or id.
      expect.soft(recording.textContent).toContain("Transcription in a remote environment");
      expect.soft(recording.textContent).not.toContain("env-a");
      expect.soft(recording.textContent).not.toContain("Synthetic");
      expect.soft(await auditAccessibility(recording)).toEqual([]);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(tracks[0]?.readyState).toBe("ended");
      expect(transcribe).not.toHaveBeenCalled();
      await begin();
      await dialog.getByRole("button", { name: "Stop voice input" }).click();
      const transcript = dialog.getByRole("textbox", { name: "Transcript" });
      await expect.element(transcript).toHaveValue("synthetic orbit");
      expect(microphone).toHaveBeenCalledTimes(2);
      expect(tracks[1]?.readyState).toBe("ended");
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith(transcribe.mock.calls[0]?.[0]);
      await transcript.fill("confirmed orbit");
      expect(memorySearch).not.toHaveBeenCalledWith(
        expect.objectContaining({ kind: "search" }),
        expect.anything(),
      );
      expect.soft(dialog.element().textContent).not.toContain("Use transcript");
      await dialog.getByRole("button", { name: "Search", exact: true }).click();
      await expect.element(page.getByRole("searchbox")).toHaveValue("confirmed orbit");
      await expect.element(page.getByText("No pages found")).toBeVisible();
      expect(memorySearch).toHaveBeenCalledWith(
        { kind: "search", query: "confirmed orbit" },
        expect.any(AbortSignal),
      );
      // Dictated content keeps its own action and lands in the page editor.
      await page.getByRole("button", { name: "New page" }).click();
      await page.getByRole("button", { name: "Dictate content" }).click();
      const content = page.getByRole("dialog", { name: "Dictate content" });
      await content.getByRole("button", { name: "Start voice input" }).click();
      await content.getByRole("button", { name: "Stop voice input" }).click();
      await content.getByRole("button", { name: "Use transcript" }).click();
      await expect
        .element(page.getByRole("textbox", { name: "Content" }))
        .toHaveValue("synthetic orbit");
    },
  );
});

it("#786/AC-1, #786/AC-2, #786/AC-4 confirms scope before reading and reviews after resume", async () => {
  setup({ destination: "env-a" });
  const { MemoryWorkspace } = await import("../components/MemoryWorkspace");
  type Knowledge = Extract<OwnedMemoryRequest["action"], { kind: "knowledge" }>;
  const commands: Knowledge["command"][] = [];
  const grantId = "12345678-1234-4234-8234-123456789abc";
  const digest = "a".repeat(64);
  const summary = "Keep project caches separate.";
  let phase: "failed" | "complete" = "failed";
  let reviewed = false;
  memorySearch
    .mockReset()
    .mockImplementation(
      async (action: OwnedMemoryRequest["action"]): Promise<OwnedMemoryResult> => {
        if (action.kind === "overview") {
          return { status: "overview", pages: 0, versions: 0, sessions: 0, observations: 0 };
        }
        if (action.kind === "knowledgeSources") return { status: "knowledgeSources", sources: [] };
        if (action.kind !== "knowledge") return { status: "hits", hits: [] };
        const { command } = action;
        commands.push(command);
        if (command.kind === "preview") {
          return { status: "knowledgePreview", digest, account: null, directory: null };
        }
        if (command.kind === "resume") phase = "complete";
        if (command.kind === "review") reviewed = true;
        return {
          status: "knowledgeProgress",
          grantId,
          generation: 1,
          phase,
          cursor: 1,
          batch: 1,
          pending:
            phase === "complete" && !reviewed
              ? [
                  {
                    id: 7,
                    reference: "b".repeat(64),
                    fingerprint: "c".repeat(64),
                    author: "d".repeat(64),
                    occurredAt: 1_780_000_000_000,
                    summary,
                    category: "decision",
                    relation: "conflict",
                  },
                ]
              : [],
        };
      },
    );
  await using _screen = await render(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.element(button("Import Markdown")).toBeEnabled();
  await expect.element(button("Import knowledge").first()).toBeVisible();
  await button("Import knowledge").first().click();
  for (const [name, option] of [
    ["Date range", "Last 7 days"],
    ["Provider", "Local"],
  ] as const) {
    await page.getByRole("combobox", { name }).click();
    await page.getByRole("option", { name: option }).click();
  }
  await page.getByRole("checkbox", { name: "Git", exact: true }).click();
  await page.getByRole("checkbox", { name: "Decisions" }).click();
  await button("Preview scope").click();
  await expect.element(button("Start analysis")).toBeDisabled();
  expect(commands).toEqual([{ kind: "preview" }]);
  await page.getByRole("checkbox", { name: /authorize/i }).click();
  await button("Start analysis").click();
  await button("Resume").click();
  expect(commands).toContainEqual({ kind: "start", confirmed: true, digest });
  await page.getByRole("button", { name: /open review/i }).click();
  await expect.element(page.getByText(summary)).toBeVisible();
  expect(commands.some((command) => command.kind === "review")).toBe(false);
  await button("Accept as new version").click();
  await expect.element(page.getByText(summary)).not.toBeInTheDocument();
  expect(commands).toContainEqual({ kind: "review", id: 7, decision: "accept" });
});

it("#786/AC-3, #786/AC-5 binds external consent and revocation to the preview and grant", async () => {
  setup({ destination: "env-a" });
  const { MemoryWorkspace } = await import("../components/MemoryWorkspace");
  type Knowledge = Extract<OwnedMemoryRequest["action"], { kind: "knowledge" }>;
  const grantId = "12345678-1234-4234-8234-123456789abc";
  const calls: Knowledge[] = [];
  const binding = { account: "demo", directory: "/synthetic", digest: "a".repeat(64) };
  memorySearch
    .mockReset()
    .mockImplementation(
      async (action: OwnedMemoryRequest["action"]): Promise<OwnedMemoryResult> => {
        if (action.kind === "overview")
          return { status: "overview", pages: 0, versions: 0, sessions: 0, observations: 0 };
        if (action.kind === "knowledgeSources") {
          const selection = calls.at(-1)?.selection;
          return {
            status: "knowledgeSources",
            sources: selection
              ? [{ selection, grantId, generation: 5, phase: "cancelled", cursor: 0, batch: 0 }]
              : [],
          };
        }
        if (action.kind === "claudeMemoryCandidates") {
          const { account, directory } = binding;
          return {
            status: "claudeMemoryCandidates",
            candidates: [{ account, directory, bound: false }],
          };
        }
        if (action.kind !== "knowledge") return { status: "hits", hits: [] };
        calls.push(action);
        const { kind } = action.command;
        if (kind === "preview") return { status: "knowledgePreview", ...binding };
        return {
          status: "knowledgeProgress",
          grantId,
          generation: 5,
          cursor: 0,
          batch: 0,
          pending: [],
          phase: kind === "cancel" ? "cancelled" : kind === "revoke" ? "revoked" : "running",
        };
      },
    );
  await using _screen = await render(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.element(button("Import knowledge").first()).toBeEnabled();
  await button("Import knowledge").first().click();
  for (const [name, option] of [
    ["Date range", "Last 30 days"],
    ["Provider", "Local"],
  ] as const) {
    await page.getByRole("combobox", { name }).click();
    await page.getByRole("option", { name: option }).click();
  }
  await page.getByRole("checkbox", { name: "Claude" }).click();
  await page.getByRole("checkbox", { name: "Lessons" }).click();
  expect(calls).toHaveLength(0);
  await expect.element(button("Preview scope")).toBeDisabled();
  await page.getByRole("radio", { name: `${binding.account} · ${binding.directory}` }).click();
  await button("Confirm directory").click();
  await button("Preview scope").click();
  await expect.element(button("Start analysis")).toBeDisabled();
  await page.getByRole("checkbox", { name: /authorize/i }).click();
  await button("Start analysis").click();
  await button("Cancel analysis").click();
  await expect.element(button("Resume")).toBeEnabled();
  await button("Revoke access").click();
  await expect.element(button("Confirm revocation")).toBeVisible();
  await page.getByRole("combobox", { name: "Environment" }).click();
  await page.getByRole("option", { name: "Other" }).click();
  await button("Import knowledge").first().click();
  await expect.element(button("Claude")).not.toBeInTheDocument();
  await page.getByRole("combobox", { name: "Environment" }).click();
  await page.getByRole("option", { name: "Synthetic" }).click();
  await button("Import knowledge").first().click();
  await button("Claude").click();
  await expect.element(button("Confirm revocation")).not.toBeInTheDocument();
  expect(calls.at(-1)?.command).toEqual({ kind: "cancel" });
  await button("Revoke access").click();
  await button("Confirm revocation").click();
  await expect.element(button("Resume")).not.toBeInTheDocument();
  expect(calls[1]).toEqual({
    ...calls[0],
    command: { kind: "start", confirmed: true, ...binding, activate: true },
  });
  expect(calls.at(-1)?.command).toEqual({ kind: "revoke", grantId });
});
