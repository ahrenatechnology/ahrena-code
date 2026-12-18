import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderEffectiveSettings,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

// The popup sits above the sheet's backdrop only with the app's styles. (#286)
import "~/index.css";

import { render } from "../../../test/render";
import { ProviderEffectiveSettingsSheet } from "./ProviderEffectiveSettingsSheet";
import { useProviderEffectiveSettings, type SaveRequest } from "./useProviderEffectiveSettings";

const instanceId = ProviderInstanceId.make("claude");
const driver = ProviderDriverKind.make("claude");

const settings: ProviderEffectiveSettings = {
  driver: "claude" as ProviderEffectiveSettings["driver"],
  rows: [
    {
      id: "autoCompaction",
      key: "autoCompactWindow",
      value: "300000",
      source: "appSetting",
      editable: true,
    },
  ],
  unreadableFiles: [],
  nothingConfigured: false,
  limitedPermissions: false,
};

function Harness(props: {
  readonly connected: boolean;
  readonly canEdit: boolean;
  readonly read: () => Promise<{ _tag: "Read"; settings: ProviderEffectiveSettings }>;
  readonly save: (request: SaveRequest) => Promise<boolean>;
}) {
  const { open, sheet } = useProviderEffectiveSettings({
    environmentLabel: "This Mac",
    connected: props.connected,
    canEdit: props.canEdit,
    read: props.read,
    save: props.save,
    appValues: () => ({
      autoCompactWindow: "300000",
      idleCompaction: "default",
      launchArgs: "",
      binaryPath: "",
    }),
    formatTime: () => "14:02",
  });
  return (
    <>
      <button
        type="button"
        onClick={(event) =>
          open({ instanceId, driver, providerLabel: "Claude" }, event.currentTarget)
        }
      >
        Open settings
      </button>
      {sheet ? <ProviderEffectiveSettingsSheet {...sheet} /> : null}
    </>
  );
}

const read = () => vi.fn(() => Promise.resolve({ _tag: "Read" as const, settings }));

describe("useProviderEffectiveSettings", () => {
  it("#286/AC-2 sends an empty value for Restore default, so the setting falls back", async () => {
    const save = vi.fn<(request: SaveRequest) => Promise<boolean>>().mockResolvedValue(true);
    await using screen = await render(<Harness connected canEdit read={read()} save={save} />);
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await userEvent.click(page.getByRole("button", { name: "Edit" }));

    await userEvent.click(page.getByRole("button", { name: "Restore default" }));

    await expect.element(page.getByText(/^Saved\./)).toBeVisible();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      instanceId,
      driver,
      rowId: "autoCompaction",
      value: "",
    });
  });

  it("#286/AC-2 offers no edit and sends nothing when the session lacks the scopes", async () => {
    const save = vi.fn<(request: SaveRequest) => Promise<boolean>>();
    await using screen = await render(
      <Harness connected canEdit={false} read={read()} save={save} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));

    await expect.element(page.getByText("300,000 tokens")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("#286/AC-2 does not read while disconnected and says the environment is unreachable", async () => {
    const reader = read();
    await using screen = await render(
      <Harness connected={false} canEdit read={reader} save={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));

    await expect.element(page.getByText("Could not connect to This Mac.")).toBeVisible();
    expect(reader).not.toHaveBeenCalled();
  });
});
