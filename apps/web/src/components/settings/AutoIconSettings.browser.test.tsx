// The Auto icon flow drawn in docs/wireframes/auto-custom-icon.wireframe.html.
import {
  AutoIconError,
  DEFAULT_FRAMEWORK_AGENT,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ThreadId,
  type ServerSettings,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Option from "effect/Option";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, type Screen } from "../../../test/render";
import { AgentShelf } from "../chat/AgentShelf";
import { ThreadCoordinator } from "../sidebar/ThreadCoordinator";
import type { Thread } from "../../types";
import { AhrenaLabsSettings } from "./AhrenaLabsSettings";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the scoped hooks read the live environment store and settings scope.
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((select?: (settings: unknown) => unknown) =>
    select ? select(current.settings) : current.settings) as never,
  useScopedSettingsMixed: () => current.mixed,
  useUpdateScopedSettings: (() => current.update) as never,
}));

const current = vi.hoisted(() => ({
  settings: {} as Partial<ServerSettings>,
  mixed: false,
  update: (() => undefined) as (patch: Partial<ServerSettings>) => void,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the connection comes from the live environment store.
vi.mock(import("./useAutoIconConnection"), () => ({
  useAutoIconConnection: (() => connection) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the portrait reads the chat's environment settings from the live store.
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_id: unknown, select?: (settings: unknown) => unknown) =>
    select ? select(current.settings) : current.settings) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the portrait reads the chat's connection from the live store.
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  usePreparedConnection: (() => Option.some(connection)) as never,
}));
// One object, as the store hands back: a new one per render would refetch the icon forever.
const connection = vi.hoisted(() => ({ environmentId: "env" }));

const requests = vi.hoisted(() => ({
  models: vi.fn(),
  generate: vi.fn(),
  upload: vi.fn(),
  accept: vi.fn(),
  remove: vi.fn(),
  image: vi.fn(),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the environment HTTP API stands behind these calls.
vi.mock(import("./autoIconRequests"), async (original) => ({
  ...(await original()),
  autoIconRequests: requests as never,
}));

const PREVIEW = { previewId: "p1", mimeType: "image/png" as const, dataBase64: "iVBORw0KGgo=" };
const MODEL = { source: "openai" as const, model: "gpt-image-1" };

/** Resets the stand-ins; `settings` and `mixed` set the scope the rows read. */
function setup(settings: Partial<ServerSettings> = {}, mixed = false) {
  current.settings = { ...DEFAULT_SERVER_SETTINGS, ...settings };
  current.mixed = mixed;
  current.update = vi.fn();
  for (const request of Object.values(requests)) request.mockClear();
  requests.models.mockResolvedValue({
    sources: [
      { source: "openai", models: [{ id: "gpt-image-1", name: "GPT Image 1" }] },
      { source: "xai", models: [], failure: "unavailable" },
    ],
  });
  requests.generate.mockResolvedValue(PREVIEW);
  requests.upload.mockResolvedValue(PREVIEW);
  requests.accept.mockResolvedValue(undefined);
  requests.remove.mockResolvedValue(undefined);
  requests.image.mockResolvedValue(null);
}

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- SettingsRow needs the settings scope the hooks above stand in for.
vi.mock(import("./settingsLayout"), () => ({
  SettingsRow: (({ title, description, control, status, children }: Record<string, ReactNode>) => (
    <div>
      <h3>{title}</h3>
      <p>{description}</p>
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));

// The other Ahrena rows do not change.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the other Ahrena rows and their controls do not change.
vi.mock(import("./ScopedSwitch"), () => ({ ScopedSwitch: (() => null) as never }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the other Ahrena rows and their controls do not change.
vi.mock(import("./ScopedAutoPersonaRow"), () => ({ ScopedAutoPersonaRow: (() => null) as never }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the other Ahrena rows and their controls do not change.
vi.mock(import("./ScopedAutoDisplayNameRow"), () => ({
  ScopedAutoDisplayNameRow: (() => null) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the other Ahrena rows and their controls do not change.
vi.mock(import("./DefaultExecutionMachineRow"), () => ({
  DefaultExecutionMachineRow: (() => null) as never,
}));

const MB = 1024 * 1024;

async function pngFile() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
  return new File([blob], "my-icon.png", { type: "image/png" });
}

async function upload(screen: Screen, file: File) {
  // Asserted first, so a missing row fails on its name and not on a null input.
  await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeVisible();
  await userEvent.upload(
    screen.container.querySelector<HTMLInputElement>("input[type=file]")!,
    file,
  );
}

describe("Ahrena Auto icon (#1194)", () => {
  it("#1194/AC-1 offers only Upload image while no image model is selected", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByRole("heading", { name: "Auto icon" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Generate" })).not.toBeInTheDocument();
  });

  it("#1194/AC-2 shows the Image model setting, set to None by default", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await expect
      .element(screen.getByRole("combobox", { name: "Image model" }))
      .toHaveTextContent("None");
  });

  it("#1194/AC-6 previews an uploaded image and discards it", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await upload(screen, await pngFile());
    await expect.element(screen.getByRole("button", { name: "Use this icon" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    await expect
      .element(screen.getByRole("button", { name: "Use this icon" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Remove custom icon" }))
      .not.toBeInTheDocument();
  });

  it.each([
    [
      "a wrong type",
      new File(["%PDF"], "notes.pdf", { type: "application/pdf" }),
      /PNG, JPEG or WebP image/,
    ],
    [
      "over 2 MB",
      new File([new Uint8Array(2 * MB + 1)], "photo.jpg", { type: "image/jpeg" }),
      /larger than 2 MB/,
    ],
  ])("#1194/AC-6 rejects a file of %s and changes nothing", async (_case, file, message) => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await upload(screen, file);
    await expect.element(screen.getByText(message)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Use this icon" }))
      .not.toBeInTheDocument();
  });

  it("#1194/AC-2 lists only the catalog's models, by source, and keeps the choice", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await userEvent.click(screen.getByRole("combobox", { name: "Image model" }));
    await userEvent.click(screen.getByRole("option", { name: "GPT Image 1" }));
    expect(current.update).toHaveBeenCalledWith({ imageGenerationModel: MODEL });
    expect(requests.models).toHaveBeenCalledOnce();
  });

  it("#1194/AC-3 generates with the selected model, then Use this icon or Discard", async () => {
    setup({ imageGenerationModel: MODEL });
    await using screen = await render(<AhrenaLabsSettings />);
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Description (optional)" }),
      "purple cap",
    );
    await userEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect(requests.generate).toHaveBeenCalledWith(expect.anything(), "purple cap");
    await expect.element(screen.getByRole("img", { name: "Preview" })).toBeVisible();
    expect(requests.accept).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Use this icon" }));
    expect(requests.accept).toHaveBeenCalledWith(expect.anything(), "p1");
    await expect
      .element(screen.getByRole("button", { name: "Use this icon" }))
      .not.toBeInTheDocument();
  });

  describe("#1194/AC-4 the Auto portrait", () => {
    const environmentId = EnvironmentId.make("env");
    const autoThread = { environmentId, agentSelection: DEFAULT_FRAMEWORK_AGENT };
    const surfaces = (
      <>
        <ThreadCoordinator thread={autoThread as EnvironmentThreadShell} />
        <AgentShelf
          environmentId={environmentId}
          projectId={null}
          thread={autoThread as Thread}
          target={{ environmentId, threadId: ThreadId.make("auto-thread") }}
          routeKind="server"
          provider="codex"
          busy={false}
          compact={false}
        />
      </>
    );
    const customIcons = (root: Element) => root.querySelectorAll("img[src^='blob:']").length;

    // An applied icon is drawn only under the Custom avatar style.
    it("#1194/AC-4 shows an accepted icon in the sidebar coordinator and on the agent shelf", async () => {
      setup({ autoIconRevision: "r1", agentAvatarStyle: "custom" });
      requests.image.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
      await using screen = await render(surfaces);
      const coordinator = screen.getByLabelText("Coordinating agent: Ahrena Auto");
      await expect.poll(() => customIcons(coordinator.element())).toBe(1);
      const trigger = screen.getByRole("button", { name: "Open agent shelf" });
      expect(customIcons(trigger.element())).toBe(1);
      await userEvent.click(trigger);
      const dialog = page.getByRole("dialog");
      await expect.element(dialog).toBeVisible();
      // The Auto card and the panel of the selected agent.
      expect(customIcons(dialog.element())).toBe(2);
      // Every surface shares one read of the icon.
      expect(requests.image.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it("#1194/AC-4 keeps the default icon without a custom one, and restores it on removal", async () => {
      setup({ autoIconRevision: "r1", agentAvatarStyle: "custom" });
      requests.image.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
      await using screen = await render(surfaces);
      const coordinator = screen.getByLabelText("Coordinating agent: Ahrena Auto");
      await expect.poll(() => customIcons(coordinator.element())).toBe(1);
      const reads = requests.image.mock.calls.length;
      current.settings = { ...current.settings, autoIconRevision: "" };
      await screen.rerender(<>{surfaces}</>);
      await expect.poll(() => customIcons(screen.container)).toBe(0);
      expect(coordinator.element().querySelector("img")?.getAttribute("src")).toMatch(
        /agents\/cartoon\/auto-character\.jpg$/,
      );
      expect(requests.image).toHaveBeenCalledTimes(reads);
    });
  });

  it("offers Remove custom icon while one exists", async () => {
    setup({ imageGenerationModel: MODEL, autoIconRevision: "r1" });
    requests.image.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
    await using screen = await render(<AhrenaLabsSettings />);
    await userEvent.click(screen.getByRole("button", { name: "Remove custom icon" }));
    expect(requests.remove).toHaveBeenCalledOnce();
  });

  it("#1194/AC-3 turns Upload image off while generating, and Cancel changes nothing", async () => {
    setup({ imageGenerationModel: MODEL });
    let finish: (preview: typeof PREVIEW) => void = () => undefined;
    requests.generate.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await using screen = await render(<AhrenaLabsSettings />);
    await userEvent.click(screen.getByRole("button", { name: "Generate" }));
    await expect.element(screen.getByRole("button", { name: "Generating…" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeDisabled();
    await expect.element(screen.getByText("This can take up to a minute.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeEnabled();
    finish(PREVIEW);
    await expect.element(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Use this icon" }))
      .not.toBeInTheDocument();
  });

  it("#1194/AC-6 uploads an image while the model list is still loading, the picker off and labelled Loading models…", async () => {
    setup();
    requests.models.mockImplementation(() => new Promise<never>(() => undefined));
    await using screen = await render(<AhrenaLabsSettings />);
    const picker = screen.getByRole("combobox", { name: "Image model" });
    await expect.element(picker).toBeDisabled();
    await expect.element(picker).toHaveTextContent("Loading models…");
    await upload(screen, await pngFile());
    await expect.element(screen.getByRole("button", { name: "Use this icon" })).toBeVisible();
  });

  it("#1194/AC-6 uploads an image while the model list is failing", async () => {
    setup();
    requests.models.mockImplementation(() => Promise.reject(new Error("offline")));
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByText("Could not load the models.")).toBeVisible();
    await upload(screen, await pngFile());
    await expect.element(screen.getByRole("button", { name: "Use this icon" })).toBeVisible();
  });

  it("#1194/AC-2 asks to choose one environment when the selected ones differ", async () => {
    setup({}, true);
    await using screen = await render(<AhrenaLabsSettings />);
    await expect
      .element(screen.getByRole("combobox", { name: "Image model" }))
      .toHaveTextContent("Mixed");
    await expect
      .element(screen.getByText("Choose a single environment to change its icon."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Upload image" }))
      .not.toBeInTheDocument();
  });

  it.each([
    ["unavailable", /didn.t respond/],
    ["refused", /refused this request/],
    ["quota", /over its quota/],
  ] as const)(
    "#1194/AC-5 shows a %s failure, keeps the icon and offers Upload image",
    async (reason, message) => {
      setup({ imageGenerationModel: MODEL });
      requests.generate.mockRejectedValue(new AutoIconError({ reason }));
      await using screen = await render(<AhrenaLabsSettings />);
      await userEvent.click(screen.getByRole("button", { name: "Generate" }));
      await expect.element(screen.getByText(message)).toBeVisible();
      await expect.element(screen.getByText(/Your icon is unchanged/)).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeEnabled();
      expect(requests.accept).not.toHaveBeenCalled();
    },
  );

  it("#1194/AC-5 never shows the call's own error text", async () => {
    setup({ imageGenerationModel: MODEL });
    requests.generate.mockRejectedValue(new Error("upstream body: secret-ish detail"));
    await using screen = await render(<AhrenaLabsSettings />);
    await userEvent.click(screen.getByRole("button", { name: "Generate" }));
    await expect.element(screen.getByText(/Your icon is unchanged/)).toBeVisible();
    expect(screen.container.textContent).not.toContain("secret-ish detail");
  });

  it("#1194/AC-2 loads the model catalog once on opening Labs, for both rows", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeVisible();
    await expect.poll(() => requests.models.mock.calls.length).toBe(1);
    await userEvent.click(screen.getByRole("combobox", { name: "Image model" }));
    await expect.element(page.getByRole("option", { name: "GPT Image 1" })).toBeVisible();
    expect(requests.models).toHaveBeenCalledOnce();
  });

  it("#1194/AC-1 turns the select off and links to Voice and Providers when no source can draw images", async () => {
    setup();
    requests.models.mockResolvedValue({ sources: [] });
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByRole("combobox", { name: "Image model" })).toBeDisabled();
    await expect
      .element(screen.getByText(/No configured source can generate images yet/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Voice settings" }))
      .toHaveAttribute("href", "/settings/voice");
    await expect
      .element(screen.getByRole("link", { name: "Providers" }))
      .toHaveAttribute("href", "/settings/providers");
    await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeEnabled();
    await expect.element(screen.getByRole("button", { name: "Generate" })).not.toBeInTheDocument();
  });

  it("#1194/AC-2 offers Try again when a source fails to list its models", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByText("Couldn't load models from xAI.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect.poll(() => requests.models.mock.calls.length).toBe(2);
  });

  it("#1194/AC-2 names a failing source once, in the status line, not again in the open select", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByText("Couldn't load models from xAI.")).toBeVisible();
    await userEvent.click(screen.getByRole("combobox", { name: "Image model" }));
    await expect.element(page.getByRole("option", { name: "GPT Image 1" })).toBeVisible();
    expect(page.getByText("Couldn't load models from xAI.").elements()).toHaveLength(1);
    expect(page.getByText("xAI", { exact: true }).elements()).toHaveLength(0);
  });

  it("#1194/AC-2 offers Try again when the catalog fails, and lists the models after it", async () => {
    setup();
    requests.models.mockRejectedValueOnce(new Error("upstream body: secret-ish detail"));
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByText("Could not load the models.")).toBeVisible();
    expect(screen.container.textContent).not.toContain("secret-ish detail");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect.element(screen.getByText("Could not load the models.")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("combobox", { name: "Image model" }));
    await expect.element(page.getByRole("option", { name: "GPT Image 1" })).toBeVisible();
  });

  it("#1194/AC-5 shows a model no longer in the catalog as unavailable, with Generate off and Upload image on", async () => {
    setup({
      imageGenerationModel: { source: "xai", model: "grok-2-image" },
      autoIconRevision: "r1",
    });
    requests.models.mockResolvedValue({
      sources: [{ source: "openai", models: [{ id: "gpt-image-1", name: "GPT Image 1" }] }],
    });
    requests.image.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
    await using screen = await render(<AhrenaLabsSettings />);
    await expect
      .element(screen.getByRole("combobox", { name: "Image model" }))
      .toHaveTextContent("grok-2-image (unavailable)");
    await expect.element(screen.getByText(/Configure xAI again in/)).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Voice settings" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeEnabled();
    await expect.element(screen.getByRole("button", { name: "Remove custom icon" })).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Description (optional)" }))
      .not.toBeInTheDocument();
  });

  it("#1194/AC-6 applies an uploaded image with Use this icon", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    await upload(screen, await pngFile());
    await userEvent.click(screen.getByRole("button", { name: "Use this icon" }));
    expect(requests.upload).toHaveBeenCalledOnce();
    expect(requests.accept).toHaveBeenCalledWith(expect.anything(), "p1");
  });
});
