import {
  EnvironmentId,
  ProviderInstanceId,
  type ProviderEffectiveSettings,
} from "@t3tools/contracts";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

// The popup sits above the sheet's backdrop only with the app's styles.
import "~/index.css";

import { render } from "../../../test/render";
import type { AppValues, ReadOutcome } from "./ProviderEffectiveSettings.logic";
import { ProviderEffectiveSettingsSheet } from "./ProviderEffectiveSettingsSheet";
import { useProviderEffectiveSettings, type SaveRequest } from "./useProviderEffectiveSettings";

const instanceId = ProviderInstanceId.make("claude");

function settingsWith(compaction: string, limitedPermissions = false): ProviderEffectiveSettings {
  return {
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
      {
        id: "autoCompaction",
        key: "autoCompactWindow",
        value: compaction,
        source: "appSetting",
        editable: true,
      },
    ],
    unreadableFiles: [],
    nothingConfigured: false,
    limitedPermissions,
  };
}

function Harness(props: {
  readonly connected: boolean;
  readonly canEdit: boolean;
  readonly read: () => Promise<ReadOutcome>;
  readonly save: (request: SaveRequest) => Promise<boolean>;
}) {
  const [app, setApp] = useState<AppValues>({
    autoCompactWindow: "300000",
    idleCompaction: "default",
    launchArgs: "",
    binaryPath: "",
  });
  const { open, sheet } = useProviderEffectiveSettings({
    environmentId: EnvironmentId.make("env-mac"),
    environmentLabel: "This Mac",
    connected: props.connected,
    canEdit: props.canEdit,
    read: props.read,
    save: async (request) => {
      const stored = await props.save(request);
      // The stored config is the one source the editor and the sheet both read.
      if (stored) setApp((current) => ({ ...current, autoCompactWindow: request.value }));
      return stored;
    },
    appValues: () => app,
    formatTime: () => "14:02",
  });
  return (
    <>
      <button
        type="button"
        onClick={(event) =>
          open({ instanceId, driver: "claude", providerLabel: "Claude" }, event.currentTarget)
        }
      >
        Open settings
      </button>
      {sheet ? <ProviderEffectiveSettingsSheet {...sheet} /> : null}
    </>
  );
}

const ok = (value: string): Promise<ReadOutcome> =>
  Promise.resolve({ _tag: "Read", settings: settingsWith(value) });

describe("provider settings sheet state", () => {
  it("#276/AC-1 keeps the draft when the save fails and sends it again on retry", async () => {
    const save = vi.fn<(request: SaveRequest) => Promise<boolean>>();
    save.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const read = vi.fn(() => ok("300000"));
    await using screen = await render(<Harness connected canEdit read={read} save={save} />);
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await expect.element(page.getByRole("dialog", { name: "Settings of Claude" })).toBeVisible();
    await expect.element(page.getByText("This Mac", { exact: true })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Edit" }));
    const input = page.getByRole("textbox", { name: "Automatic compaction after" });
    await userEvent.fill(input, "50000");
    await expect
      .element(page.getByText("Use a number between 100,000 and 1,000,000."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

    await userEvent.fill(input, "350000");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(page.getByText(/previous value \(300,000/i)).toBeVisible();
    await expect.element(input).toHaveValue("350000");

    await userEvent.click(page.getByRole("button", { name: "Try again", exact: true }));
    await expect.element(page.getByText(/^Saved\./)).toBeVisible();
    expect(save).toHaveBeenLastCalledWith({
      instanceId,
      driver: "claude",
      rowId: "autoCompaction",
      value: "350000",
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("returns focus to the opener on Escape", async () => {
    await using screen = await render(
      <Harness connected canEdit read={() => ok("300000")} save={() => Promise.resolve(true)} />,
    );
    const opener = screen.getByRole("button", { name: "Open settings" });
    await userEvent.click(opener);
    await expect.element(page.getByRole("dialog", { name: "Settings of Claude" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(opener).toHaveFocus();
  });

  it("#276/AC-2 offers no edit without both scopes, and none once the connection drops", async () => {
    const read = () => ok("300000");
    const save = () => Promise.resolve(true);
    await using screen = await render(
      <Harness connected canEdit={false} read={read} save={save} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await expect.element(page.getByText(/Limited permissions/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Edit" })).not.toBeInTheDocument();

    await screen.rerender(<Harness connected={false} canEdit read={read} save={save} />);
    await expect.element(page.getByText(/Last read at/)).toBeVisible();
    await expect.element(page.getByText("300,000 tokens")).toBeVisible();
  });
});
