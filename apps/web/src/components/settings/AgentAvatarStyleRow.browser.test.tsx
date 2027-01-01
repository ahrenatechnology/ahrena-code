// The avatar style flow drawn in docs/wireframes/agent-avatar-style.wireframe.html.
import {
  AutoIconError,
  DEFAULT_FRAMEWORK_AGENT,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  FRAMEWORK_REVISION,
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
import { ThreadRelationshipIcon } from "../chat/ThreadRelationshipIcon";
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
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the avatars read the chat's environment settings from the live store.
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_id: unknown, select?: (settings: unknown) => unknown) =>
    select ? select(current.settings) : current.settings) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the avatars read the chat's connection from the live store.
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  usePreparedConnection: (() => Option.some(connection)) as never,
}));
// One object, as the store hands back: a new one per render would refetch the images forever.
const connection = vi.hoisted(() => ({ environmentId: "env" }));

const requests = vi.hoisted(() => ({
  models: vi.fn(),
  generate: vi.fn(),
  upload: vi.fn(),
  accept: vi.fn(),
  remove: vi.fn(),
  image: vi.fn(),
  agentUpload: vi.fn(),
  agentAccept: vi.fn(),
  agentRemove: vi.fn(),
  agentImage: vi.fn(),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the environment HTTP API stands behind these calls.
vi.mock(import("./autoIconRequests"), async (original) => ({
  ...(await original()),
  autoIconRequests: requests as never,
}));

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

const PREVIEW = { previewId: "p1", mimeType: "image/png" as const, dataBase64: "iVBORw0KGgo=" };
const BLOB = () => new Blob(["x"], { type: "image/png" });

function setup(settings: Partial<ServerSettings> = {}, mixed = false) {
  current.settings = { ...DEFAULT_SERVER_SETTINGS, ...settings };
  current.mixed = mixed;
  current.update = vi.fn();
  for (const request of Object.values(requests)) request.mockReset();
  requests.models.mockResolvedValue({ sources: [] });
  requests.upload.mockResolvedValue(PREVIEW);
  requests.accept.mockResolvedValue(undefined);
  requests.remove.mockResolvedValue(undefined);
  requests.image.mockResolvedValue(null);
  requests.agentUpload.mockResolvedValue(PREVIEW);
  requests.agentAccept.mockResolvedValue(undefined);
  requests.agentRemove.mockResolvedValue(undefined);
  requests.agentImage.mockResolvedValue(null);
}

async function pngFile() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
  return new File([blob], "mine.png", { type: "image/png" });
}

const row = (screen: Screen, name: string) =>
  screen.container.querySelector<HTMLElement>(`[data-agent-avatar="${name}"]`)!;
const shownSrc = (screen: Screen, name: string) =>
  row(screen, name).querySelector("img")?.getAttribute("src") ?? "";
const choose = async (screen: Screen, name: string, file: File) => {
  await expect
    .element(page.getByRole("button", { name: `Upload image for ${name}` }))
    .toBeVisible();
  await userEvent.upload(
    row(screen, name.toLowerCase() === "ahrena auto" ? "auto" : name.toLowerCase()).querySelector(
      "input[type=file]",
    )!,
    file,
  );
};
const stripSrcs = (screen: Screen) =>
  Array.from(
    screen.container.querySelectorAll('[aria-label="Style preview"] img'),
    (img) => img.getAttribute("src") ?? "",
  );

describe("Agent avatar style (#1325)", () => {
  it("#1325/AC-1 offers Characters, Animals and Custom, with Characters for a person who never chose", async () => {
    setup();
    await using screen = await render(<AhrenaLabsSettings />);
    const style = screen.getByRole("combobox", { name: "Avatar style" });
    await expect.element(style).toHaveTextContent("Characters");
    expect(stripSrcs(screen).every((src) => src.includes("agents/cartoon/"))).toBe(true);
    expect(stripSrcs(screen)).toContain(
      `${import.meta.env.BASE_URL}agents/cartoon/auto-character.jpg`,
    );
    await userEvent.click(style);
    await expect.element(page.getByRole("option", { name: "Animals" })).toBeVisible();
    await expect.element(page.getByRole("option", { name: "Custom" })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: "Animals" }));
    expect(current.update).toHaveBeenCalledWith({ agentAvatarStyle: "animals" });
  });

  it("#1325/AC-4 #1325/AC-6 previews every agent as its animal and Auto as the raven", async () => {
    setup({ agentAvatarStyle: "animals", autoIconRevision: "r1" });
    requests.image.mockResolvedValue(BLOB());
    await using screen = await render(<AhrenaLabsSettings />);
    await expect
      .element(screen.getByRole("combobox", { name: "Avatar style" }))
      .toHaveTextContent("Animals");
    expect(stripSrcs(screen).every((src) => src.includes("agents/animal/"))).toBe(true);
    expect(stripSrcs(screen)).toContain(`${import.meta.env.BASE_URL}agents/animal/auto-animal.jpg`);
    // The Auto icon row keeps showing the stored icon outside Custom.
    await expect
      .poll(() => screen.getByRole("img", { name: "Auto icon" }).element().getAttribute("src"))
      .toMatch(/^blob:/);
  });

  it("asks to choose one environment when the selected ones use different styles", async () => {
    setup({}, true);
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByText(/use different styles/)).toBeVisible();
    expect(screen.container.querySelector('[aria-label="Style preview"]')).toBeNull();
  });

  describe("#1325/AC-5 Custom", () => {
    it("#1325/AC-5 lists Auto and every agent, each on its Characters image without an upload", async () => {
      setup({ agentAvatarStyle: "custom" });
      await using screen = await render(<AhrenaLabsSettings />);
      await expect
        .element(page.getByRole("button", { name: "Upload image for Athena" }))
        .toBeVisible();
      expect(shownSrc(screen, "athena")).toMatch(/agents\/cartoon\/athena\.jpg$/);
      expect(shownSrc(screen, "auto")).toMatch(/agents\/cartoon\/auto-character\.jpg$/);
      expect(screen.container.querySelectorAll("[data-agent-avatar]").length).toBe(24);
      await expect
        .element(page.getByRole("button", { name: "Remove image for Athena" }))
        .not.toBeInTheDocument();
    });

    it("#1325/AC-5 refuses a file that is not an image and changes nothing", async () => {
      setup({ agentAvatarStyle: "custom" });
      await using screen = await render(<AhrenaLabsSettings />);
      await choose(screen, "Athena", new File(["%PDF"], "notes.pdf", { type: "application/pdf" }));
      await expect
        .element(screen.getByText(/notes\.pdf isn't a PNG, JPEG or WebP image/))
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Use this image" }))
        .not.toBeInTheDocument();
      expect(requests.agentUpload).not.toHaveBeenCalled();
    });

    it("#1325/AC-5 refuses a file over 2 MB", async () => {
      setup({ agentAvatarStyle: "custom" });
      await using screen = await render(<AhrenaLabsSettings />);
      await choose(
        screen,
        "Argos",
        new File([new Uint8Array(2 * 1024 * 1024 + 1)], "photo.jpg", { type: "image/jpeg" }),
      );
      await expect.element(screen.getByText(/photo\.jpg is larger than 2 MB/)).toBeVisible();
    });

    it("#1325/AC-5 previews an upload, discards it, then uses it and removes it", async () => {
      setup({ agentAvatarStyle: "custom" });
      await using screen = await render(<AhrenaLabsSettings />);
      await choose(screen, "Athena", await pngFile());
      await expect.element(page.getByRole("button", { name: "Use this image" })).toBeVisible();
      expect(requests.agentUpload).toHaveBeenCalledWith(
        connection,
        "athena",
        expect.any(Uint8Array),
      );
      await userEvent.click(page.getByRole("button", { name: "Discard" }));
      await expect
        .element(page.getByRole("button", { name: "Use this image" }))
        .not.toBeInTheDocument();
      expect(requests.agentAccept).not.toHaveBeenCalled();

      await choose(screen, "Athena", await pngFile());
      await userEvent.click(page.getByRole("button", { name: "Use this image" }));
      expect(requests.agentAccept).toHaveBeenCalledWith(connection, "athena", "p1");

      current.settings = { ...current.settings, agentAvatarRevisions: { athena: "r1" } };
      requests.agentImage.mockResolvedValue(BLOB());
      await screen.rerender(<AhrenaLabsSettings />);
      await expect.poll(() => shownSrc(screen, "athena")).toMatch(/^blob:/);
      await userEvent.click(page.getByRole("button", { name: "Remove image for Athena" }));
      expect(requests.agentRemove).toHaveBeenCalledWith(connection, "athena");
    });

    it("#1325/AC-5 keeps the preview and says so when saving fails, never with the call's own text", async () => {
      setup({ agentAvatarStyle: "custom" });
      requests.agentAccept.mockRejectedValue(new Error("secret server detail"));
      await using screen = await render(<AhrenaLabsSettings />);
      await choose(screen, "Athena", await pngFile());
      await userEvent.click(page.getByRole("button", { name: "Use this image" }));
      await expect.element(screen.getByText("Couldn't save the image. Try again.")).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Use this image" })).toBeVisible();
      expect(screen.container.textContent).not.toContain("secret server detail");
    });

    it("#1325/AC-6 uploads Auto's image through the Auto icon", async () => {
      setup({ agentAvatarStyle: "custom" });
      await using screen = await render(<AhrenaLabsSettings />);
      await choose(screen, "Ahrena Auto", await pngFile());
      await userEvent.click(page.getByRole("button", { name: "Use this image" }));
      expect(requests.upload).toHaveBeenCalledOnce();
      expect(requests.accept).toHaveBeenCalledWith(connection, "p1");
      expect(requests.agentUpload).not.toHaveBeenCalled();
      expect(requests.upload.mock.calls[0]?.[1]).toBeInstanceOf(Uint8Array);
      void AutoIconError;
    });
  });

  describe("#1325/AC-2 the surfaces", () => {
    const environmentId = EnvironmentId.make("env");
    const athena = { id: "ahrena-engineering-development:athena", revision: FRAMEWORK_REVISION };
    const athenaThread = { environmentId, agentSelection: athena };
    const autoThread = { environmentId, agentSelection: DEFAULT_FRAMEWORK_AGENT };
    const surfaces = (
      <>
        <ThreadCoordinator thread={athenaThread as EnvironmentThreadShell} />
        <ThreadCoordinator thread={autoThread as EnvironmentThreadShell} autoName="Kleber" />
        <ThreadRelationshipIcon status="running" agentName="apollo" environmentId={environmentId} />
        <AgentShelf
          environmentId={environmentId}
          projectId={null}
          thread={athenaThread as Thread}
          target={{ environmentId, threadId: ThreadId.make("athena-thread") }}
          routeKind="server"
          provider="codex"
          busy={false}
          compact={false}
        />
      </>
    );
    const portraits = (root: Element) =>
      Array.from(root.querySelectorAll("img"), (img) => img.getAttribute("src") ?? "");

    it("#1325/AC-2 #1325/AC-6 switch every avatar at once, Auto included, whatever its name", async () => {
      setup();
      await using screen = await render(surfaces);
      await expect.element(screen.getByLabelText("Coordinating agent: Athena")).toBeVisible();
      expect(portraits(screen.container)).toEqual([
        expect.stringMatching(/agents\/cartoon\/athena\.jpg$/),
        expect.stringMatching(/agents\/cartoon\/auto-character\.jpg$/),
        expect.stringMatching(/agents\/cartoon\/apollo\.jpg$/),
        expect.stringMatching(/agents\/cartoon\/athena\.jpg$/),
      ]);
      // No generic robot for Auto.
      expect(
        screen.getByLabelText("Coordinating agent: Kleber").element().querySelector("svg"),
      ).toBeNull();

      current.settings = { ...current.settings, agentAvatarStyle: "animals" };
      await screen.rerender(<>{surfaces}</>);
      await expect
        .poll(() => portraits(screen.container).every((src) => src.includes("agents/animal/")))
        .toBe(true);
      expect(portraits(screen.container)[1]).toMatch(/agents\/animal\/auto-animal\.jpg$/);

      await userEvent.click(screen.getByRole("button", { name: "Open agent shelf" }));
      const dialog = page.getByRole("dialog");
      await expect.element(dialog).toBeVisible();
      // The Auto card, every agent card and the panel of the selected agent.
      const inShelf = portraits(dialog.element());
      expect(inShelf.length).toBeGreaterThan(2);
      expect(inShelf.every((src) => src.includes("agents/animal/"))).toBe(true);
    });

    it("#1325/AC-5 #1325/AC-6 draw uploads only under Custom, falling back to Characters", async () => {
      setup({
        agentAvatarStyle: "custom",
        autoIconRevision: "a1",
        agentAvatarRevisions: { athena: "r9" },
      });
      requests.image.mockResolvedValue(BLOB());
      requests.agentImage.mockResolvedValue(BLOB());
      await using screen = await render(surfaces);
      await expect
        .poll(() => portraits(screen.container).filter((src) => src.startsWith("blob:")).length)
        .toBe(3);
      expect(portraits(screen.container)[2]).toMatch(/agents\/cartoon\/apollo\.jpg$/);
      expect(requests.agentImage).toHaveBeenCalledWith(connection, "athena");

      current.settings = { ...current.settings, agentAvatarStyle: "characters" };
      await screen.rerender(<>{surfaces}</>);
      await expect
        .poll(() => portraits(screen.container).some((src) => src.startsWith("blob:")))
        .toBe(false);
    });
  });
});
