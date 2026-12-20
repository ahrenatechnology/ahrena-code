import type { EnvironmentSpeechModel } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { localModelValue } from "./LocalModelChoices.logic";
import { useLocalModelSelection, type LocalModelSelection } from "./useLocalModelSelection";

const speech = vi.hoisted(() => ({
  download: vi.fn(),
  select: vi.fn(),
  cancel: vi.fn(),
  choose: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@t3tools/client-runtime/voice-input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/voice-input")>()),
  cancelEnvironmentSpeechModelDownload: speech.cancel,
  downloadEnvironmentSpeechModel: speech.download,
  getEnvironmentSpeechModels: vi.fn(),
  getEnvironmentSpeechStatus: vi.fn(),
  selectEnvironmentSpeechModel: speech.select,
}));
// The mocked calls return plain values, so running one is resolving it.
vi.mock("../../speech/runEnvironmentSpeech", () => ({
  runEnvironmentSpeech: (value: unknown) => Promise.resolve(value),
}));
vi.mock("../../speech/voiceConsent", () => ({ chooseAudioDestination: speech.choose }));
vi.mock("../../state/session", () => ({ readPreparedConnection: () => ({ prepared: true }) }));
vi.mock("../ui/toast", () => ({ toastManager: { add: speech.toast } }));

const ENVIRONMENT = "env-1";
const INSTALLED = "installed-model";
const MISSING = "missing-model";
const PREVIOUS = "previous-choice";

type CatalogState = EnvironmentSpeechModel["state"];
const catalogModel = (id: string, state: CatalogState, active = false) => ({
  id,
  name: id,
  size: 1,
  state,
  active,
});
const CATALOG = new Map([
  [ENVIRONMENT, [catalogModel(INSTALLED, "installed"), catalogModel(MISSING, "downloadable")]],
]);

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

/** Mounts the hook and hands back its latest return value. */
async function mountSelection() {
  let latest: LocalModelSelection | undefined;
  function Probe() {
    latest = useLocalModelSelection();
    return null;
  }
  const screen = await render(<Probe />);
  const current = () => {
    if (!latest) throw new Error("the hook has not rendered");
    return latest;
  };
  return { current, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

/** Every test starts from mocks with no calls and no queued results. */
function freshSpeech(): Disposable {
  const reset = () => Object.values(speech).forEach((mock) => mock.mockReset());
  reset();
  return { [Symbol.dispose]: reset };
}

describe("useLocalModelSelection", () => {
  it("activates an installed model and chooses its environment as the destination", async () => {
    using _speech = freshSpeech();
    speech.select.mockReturnValue("selected");
    await using mounted = await mountSelection();
    const { current } = mounted;

    await act(async () => {
      expect(current().pick(localModelValue(ENVIRONMENT, INSTALLED), CATALOG, PREVIOUS)).toBe(true);
    });

    await vi.waitFor(() => expect(speech.choose).toHaveBeenCalledOnce());
    expect(speech.select).toHaveBeenCalledWith({ prepared: true }, INSTALLED);
    expect(speech.choose).toHaveBeenCalledWith({ kind: "environment", environmentId: ENVIRONMENT });
    expect(speech.download).not.toHaveBeenCalled();
    expect(current().pending).toBeNull();
    expect(current().revision).toBe(1);
  });

  it("downloads a model that is not installed, then chooses it once it is active", async () => {
    using _speech = freshSpeech();
    const finished = deferred<unknown>();
    speech.download.mockReturnValue(finished.promise);
    await using mounted = await mountSelection();
    const { current } = mounted;

    await act(async () => {
      current().pick(localModelValue(ENVIRONMENT, MISSING), CATALOG, PREVIOUS);
    });

    expect(speech.download).toHaveBeenCalledWith({ prepared: true }, MISSING);
    expect(current().pending?.modelId).toBe(MISSING);
    expect(speech.choose).not.toHaveBeenCalled();

    await act(async () => {
      finished.resolve({ models: [catalogModel(MISSING, "installed", true)] });
    });

    await vi.waitFor(() => expect(current().pending).toBeNull());
    expect(speech.choose).toHaveBeenCalledWith({ kind: "environment", environmentId: ENVIRONMENT });
  });

  it("keeps the previous choice when the Builder cancels the download", async () => {
    using _speech = freshSpeech();
    const finished = deferred<unknown>();
    speech.download.mockReturnValue(finished.promise);
    speech.cancel.mockReturnValue("cancelled");
    await using mounted = await mountSelection();
    const { current } = mounted;
    await act(async () => {
      current().pick(localModelValue(ENVIRONMENT, MISSING), CATALOG, PREVIOUS);
    });
    const downloading = current().message([
      { ...catalogModel(MISSING, "downloading"), downloaded: 0 },
    ]);
    expect(downloading?.kind).toBe("downloading");

    await act(async () => {
      if (downloading?.kind === "downloading") downloading.onCancel();
    });
    await vi.waitFor(() => expect(current().pending).toBeNull());

    expect(speech.cancel).toHaveBeenCalledWith({ prepared: true }, MISSING);
    expect(current().message([])).toMatchObject({ kind: "cancelled", previousChoice: PREVIOUS });
    await act(async () => {
      finished.resolve({ models: [catalogModel(MISSING, "downloadable")], cancelled: true });
    });
    expect(speech.choose).not.toHaveBeenCalled();
  });

  it("lets a later choice of a destination win over a download that finishes after it", async () => {
    using _speech = freshSpeech();
    const finished = deferred<unknown>();
    speech.download.mockReturnValue(finished.promise);
    speech.select.mockReturnValue("selected");
    await using mounted = await mountSelection();
    const { current } = mounted;
    await act(async () => {
      current().pick(localModelValue(ENVIRONMENT, MISSING), CATALOG, PREVIOUS);
    });

    await act(async () => {
      current().supersede();
    });
    await act(async () => {
      finished.resolve({ models: [catalogModel(MISSING, "installed", false)] });
    });

    await vi.waitFor(() => expect(current().pending).toBeNull());
    expect(speech.select).toHaveBeenCalledWith({ prepared: true }, MISSING);
    expect(speech.choose).not.toHaveBeenCalled();
  });

  it("names the model in the warning when selecting it fails", async () => {
    using _speech = freshSpeech();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    speech.select.mockImplementation(() => Promise.reject(new Error("refused")));
    await using mounted = await mountSelection();
    const { current } = mounted;

    await act(async () => {
      current().pick(localModelValue(ENVIRONMENT, INSTALLED), CATALOG, PREVIOUS);
    });

    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      operation: "select-speech-model",
      environmentId: ENVIRONMENT,
      modelId: INSTALLED,
    });
  });
});
