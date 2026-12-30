// End-to-end skeleton, drawn in docs/wireframes/auto-custom-icon.wireframe.html.
// Red until the feature exists, so it is skipped unless VITE_E2E_SKELETON=1:
//   VITE_E2E_SKELETON=1 vp test run --project browser AutoIconSettings
// The layer that makes these pass removes the gate.
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, type Screen } from "../../../test/render";
import { AhrenaLabsSettings } from "./AhrenaLabsSettings";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the scoped hooks read the live environment store and settings scope.
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((select?: (settings: unknown) => unknown) =>
    select ? select(DEFAULT_SERVER_SETTINGS) : DEFAULT_SERVER_SETTINGS) as never,
  useScopedSettingsMixed: () => false,
  useUpdateScopedSettings: () => vi.fn(),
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

// quarantine: #1154 red end-to-end skeleton until the feature exists
describe.skipIf(import.meta.env.VITE_E2E_SKELETON !== "1")("Ahrena Auto icon (#1154)", () => {
  it("#1154/AC-1 offers only Upload image while no image model is selected", async () => {
    await using screen = await render(<AhrenaLabsSettings />);
    await expect.element(screen.getByRole("heading", { name: "Auto icon" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Upload image" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Generate" })).not.toBeInTheDocument();
  });

  it("#1154/AC-2 shows the Image model setting, set to None by default", async () => {
    await using screen = await render(<AhrenaLabsSettings />);
    await expect
      .element(screen.getByRole("combobox", { name: "Image model" }))
      .toHaveTextContent("None");
  });

  it("#1154/AC-6 previews an uploaded image and discards it", async () => {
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
  ])("#1154/AC-6 rejects a file of %s and changes nothing", async (_case, file, message) => {
    await using screen = await render(<AhrenaLabsSettings />);
    await upload(screen, file);
    await expect.element(screen.getByText(message)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Use this icon" }))
      .not.toBeInTheDocument();
  });

  // quarantine: #1154 the server contract it needs does not exist yet
  it.todo("#1154/AC-2 lists only image-capable models, by source, and keeps the choice");
  // quarantine: #1154 the server contract it needs does not exist yet
  it.todo("#1154/AC-3 generates with the selected model, then Use this icon or Discard");
  // quarantine: #1154 the server contract it needs does not exist yet
  it.todo(
    "#1154/AC-4 shows an accepted icon on the sidebar coordinator and agent shelf, not on Lineage or Subagents, and removing restores the default",
  );
  // quarantine: #1154 the server contract it needs does not exist yet
  it.todo(
    "#1154/AC-5 shows unavailable, refused and quota failures, keeps the icon and offers Upload image",
  );
  // quarantine: #1154 the server contract it needs does not exist yet
  it.todo("#1154/AC-6 applies an uploaded image with Use this icon");
});
