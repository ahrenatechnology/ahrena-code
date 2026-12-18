// Red until the dictation selector lists Whisper and Nemotron (docs/wireframes/dictation-selector-local-models.md).
// The `/api/voice/*` routes are stubbed, so no model is downloaded. Apple Speech is desktop IPC, absent
// in a browser: "after Apple Speech" (AC1) and "Apple Speech stays selectable" (AC5) belong to the
// component layer.
import type { EnvironmentSpeechModel, EnvironmentSpeechStatus } from "@t3tools/contracts";
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

type StubModel = { -readonly [K in keyof EnvironmentSpeechModel]: EnvironmentSpeechModel[K] };

const requestedModelId = (body: string | undefined): string => {
  const parsed: unknown = JSON.parse(body ?? "{}");
  return typeof parsed === "object" && parsed !== null && "modelId" in parsed
    ? String(parsed.modelId)
    : "";
};

const WHISPER = "Whisper Large v3 Turbo";
const NEMOTRON = "Nemotron Streaming 3.5";

test(
  "Transcribe with lists Whisper and Nemotron and switches to the model the Builder picks",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("demo");

    const base = {
      description: "",
      languages: ["pt", "en"],
      accuracy: 1,
      speed: 1,
      recommended: false,
      supportsLanguageDetection: true,
      supportsTranslation: false,
    } as const;
    // Q6: sizes are the catalog's byte counts; the app's formatter shows 845 MB and 716 MB.
    const catalog: Array<StubModel> = [
      {
        ...base,
        id: "handy-computer/whisper-large-v3-turbo-gguf",
        name: WHISPER,
        size: 886_000_000,
        supportsStreaming: false,
        active: false,
        state: "downloadable",
      },
      {
        ...base,
        id: "handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf",
        name: NEMOTRON,
        size: 751_000_000,
        supportsStreaming: true,
        active: false,
        state: "installed",
      },
    ];
    const [whisper, nemotron] = catalog;
    let supported = true;
    let failNextDownload = false;
    const find = (id: string) => catalog.find((model) => model.id === id);
    const activate = (id: string) => {
      for (const model of catalog) model.active = model.id === id;
    };
    const models = () => ({ models: catalog.map((model) => ({ ...model })) });

    await browser.route(/\/api\/voice\/status$/, (route) => {
      const active = catalog.find((model) => model.active);
      const status: EnvironmentSpeechStatus = supported
        ? {
            supported: true,
            state: active ? "ready" : "missing-model",
            modelId: (active ?? nemotron!).id,
            model: (active ?? nemotron!).name,
            size: (active ?? nemotron!).size,
            supportsStreaming: active?.supportsStreaming ?? false,
            supportsTranslation: false,
            acceleration: "cpu",
            benchmarkTier: "cpu",
            modelUnloadTimeout: "never",
            gpuDevices: [],
          }
        : {
            supported: false,
            reason: "voice transcription is not available on linux-riscv64",
          };
      return route.fulfill({ json: status });
    });
    await browser.route(/\/api\/voice\/models(?:\?|$)/, (route) =>
      route.fulfill({ json: models() }),
    );
    await browser.route(/\/api\/voice\/models\/select$/, (route) => {
      activate(requestedModelId(route.request.postData));
      return route.fulfill({ json: models() });
    });
    await browser.route(/\/api\/voice\/models\/download$/, (route) => {
      if (failNextDownload) {
        failNextDownload = false;
        return route.fulfill({ status: 500, json: { message: "network unreachable" } });
      }
      const model = find(requestedModelId(route.request.postData));
      if (model) {
        model.state = "downloading";
        model.downloaded = Math.floor(model.size / 4);
      }
      return route.fulfill({ json: models() });
    });
    await browser.route(/\/api\/voice\/models\/cancel$/, (route) => {
      const model = find(requestedModelId(route.request.postData));
      if (model) {
        model.state = "downloadable";
        delete model.downloaded;
      }
      return route.fulfill({ json: { ...models(), cancelled: true } });
    });

    const trigger = () => screen.getByRole("combobox", "Transcribe with");
    const reopen = async () => {
      await t3.open("/settings/voice");
      await trigger().waitFor({ timeout: 120_000 });
    };

    // AC6: nothing is preselected and nothing downloads on its own.
    await t3.open("/settings/voice");
    // A locator wait, not a sleep. The app is still on its splash screen when the page opens,
    // and the 15 s assertion timeout runs out before the settings page mounts. A busy host keeps the
    // splash for over 60 s, so the wait is 120 s.
    await trigger().waitFor({ timeout: 120_000 });
    await expect(trigger()).toHaveText("Not set");
    expect(whisper!.state).toBe("downloadable");
    // Q1 (AC7): the Models row is shown with nothing chosen, and showing it changes nothing.
    await expect(screen.getByRole("region", "Transcription models")).toBeVisible();
    await expect(trigger()).toHaveText("Not set");

    // AC1: both models are listed with their size and downloaded state.
    await trigger().tap();
    await expect(screen.getByText("Local models", { exact: true })).toBeVisible();
    await expect(screen.getByText(WHISPER, { exact: true })).toBeVisible();
    await expect(screen.getByText("845 MB · Not downloaded", { exact: true })).toBeVisible();
    await expect(screen.getByText(NEMOTRON, { exact: true })).toBeVisible();
    await expect(screen.getByText("716 MB · Downloaded", { exact: true })).toBeVisible();
    await app.screenshot("open-list");

    // AC3: a model already on disk is the choice at once.
    await screen.getByRole("option", NEMOTRON).tap();
    await expect(trigger()).toHaveText(NEMOTRON);
    await reopen();
    await expect(trigger()).toHaveText(NEMOTRON);

    // AC2: a model not on disk downloads; the trigger keeps the previous choice.
    await trigger().tap();
    await screen.getByRole("option", WHISPER).tap();
    await expect(
      screen.getByText(
        `Downloading ${WHISPER} (845 MB). It becomes your choice when the download finishes.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(screen.getByText(/^\d+% downloaded$/).first()).toBeVisible();
    await expect(trigger()).toHaveText(NEMOTRON);
    await app.screenshot("downloading");

    // AC4: cancelling keeps the previous choice and says so.
    await screen.getByRole("button", `Cancel ${WHISPER} download`).first().tap();
    await expect(
      screen.getByText(`Download cancelled. ${NEMOTRON} is still selected.`, { exact: true }),
    ).toBeVisible();
    await expect(trigger()).toHaveText(NEMOTRON);

    // AC4: a failed download keeps the previous choice and offers Try again.
    failNextDownload = true;
    await trigger().tap();
    await screen.getByRole("option", WHISPER).tap();
    await expect(screen.getByText(new RegExp(`^Could not download ${WHISPER}:`))).toBeVisible();
    await expect(trigger()).toHaveText(NEMOTRON);
    await app.screenshot("failed");

    // AC2: Try again downloads; on completion the model becomes the choice with no second action.
    await screen.getByRole("button", "Try again").tap();
    await expect(screen.getByText(/^\d+% downloaded$/).first()).toBeVisible();
    whisper!.state = "installed";
    delete whisper!.downloaded;
    activate(whisper!.id);
    await expect(trigger()).toHaveText(WHISPER);
    await reopen();
    await expect(trigger()).toHaveText(WHISPER);
    await app.screenshot("whisper-active");

    // AC7: the All models button moves focus to the Models row (`scrollToSettingsTarget` focuses
    // its target). The row is visible before the tap, so focus is what only the tap makes true.
    await screen.getByRole("button", "All models").tap();
    await expect(browser.locator("#speech-models")).toBeFocused();
    await expect(trigger()).toHaveText(WHISPER);

    // AC5: a host that cannot run local models shows both items disabled, and the reason in the helper.
    supported = false;
    await reopen();
    await trigger().tap();
    await expect(screen.getByRole("option", WHISPER)).toBeDisabled();
    await expect(screen.getByRole("option", NEMOTRON)).toBeDisabled();
    await expect(
      screen.getByText("Not available on this environment", { exact: true }).first(),
    ).toBeVisible();
    await app.screenshot("unsupported");
    await browser.keyboard.press("Escape");
    await expect(
      screen.getByText(
        /transcribe audio locally: voice transcription is not available on linux-riscv64/,
      ),
    ).toBeVisible();
    await app.screenshot("unsupported-closed");
  },
);
