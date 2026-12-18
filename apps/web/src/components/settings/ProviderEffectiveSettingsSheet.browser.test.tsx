import type { ProviderEffectiveSettings } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

// The popup sits above the sheet's backdrop only with the app's styles. (#286)
import "~/index.css";

import { render } from "../../../test/render";
import {
  ProviderEffectiveSettingsSheet,
  type ProviderEffectiveSettingsSheetProps,
  type ProviderEffectiveSettingsView,
} from "./ProviderEffectiveSettingsSheet";

const settings: ProviderEffectiveSettings = {
  driver: "claude" as ProviderEffectiveSettings["driver"],
  rows: [
    {
      id: "model",
      key: "model",
      value: "opus",
      source: "providerFile",
      sourcePath: "~/.claude/settings.json",
      editable: false,
    },
  ],
  unreadableFiles: [],
  nothingConfigured: false,
  limitedPermissions: false,
};

const ready = (
  overrides: Partial<Extract<ProviderEffectiveSettingsView, { status: "ready" }>> = {},
): ProviderEffectiveSettingsView => ({
  status: "ready",
  settings,
  readAtLabel: "14:02",
  connectionLost: false,
  refreshing: false,
  ...overrides,
});

function sheetProps(
  view: ProviderEffectiveSettingsView,
  overrides: Partial<ProviderEffectiveSettingsSheetProps> = {},
): ProviderEffectiveSettingsSheetProps {
  return {
    open: true,
    onOpenChange: vi.fn(),
    driver: "claude",
    providerLabel: "Claude",
    environmentLabel: "This Mac",
    view,
    launchArgsValue: "",
    onRefresh: vi.fn(),
    onEdit: vi.fn(),
    onDraftChange: vi.fn(),
    onSave: vi.fn(),
    onCancelEdit: vi.fn(),
    onRestoreDefault: vi.fn(),
    ...overrides,
  };
}

describe("provider settings sheet", () => {
  it("#286/AC-2 keeps the last values on screen, marked outdated, when the connection is lost", async () => {
    const onRefresh = vi.fn();
    await using _screen = await render(
      <ProviderEffectiveSettingsSheet
        {...sheetProps(ready({ connectionLost: true }), { onRefresh })}
      />,
    );

    await expect.element(page.getByRole("dialog", { name: "Settings of Claude" })).toBeVisible();
    await expect.element(page.getByText("opus", { exact: true })).toBeVisible();
    await expect.element(page.getByText("no connection", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Last read at 14:02")).toBeVisible();
    await expect
      .element(page.getByText("No connection: values from the last read, editing disabled."))
      .toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Try again", exact: true }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("#286/AC-2 shows a closed reason, never the error, when the environment is unreachable, and closes", async () => {
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <ProviderEffectiveSettingsSheet
        {...sheetProps({ status: "unreachable", reason: "refused" }, { onOpenChange })}
      />,
    );

    await expect.element(page.getByText("Could not connect to This Mac.")).toBeVisible();
    await expect.element(page.getByText("opus", { exact: true })).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Details" }));
    await expect.element(page.getByText("The connection was refused.")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Close", exact: true }).first());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("#286/AC-2 names a file it could not read and offers to read again", async () => {
    const onRefresh = vi.fn();
    const view = ready({
      settings: {
        ...settings,
        unreadableFiles: [{ path: "~/.claude/settings.json", reason: "permissionDenied" }],
      },
    });
    await using _screen = await render(
      <ProviderEffectiveSettingsSheet {...sheetProps(view, { onRefresh })} />,
    );

    await expect
      .element(
        page.getByText("Could not read ~/.claude/settings.json on This Mac: permission denied."),
      )
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Try again", exact: true }).last());
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
