import { EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useSettingsRestore } from "./SettingsPanels";

const scoped = vi.hoisted(() => ({
  stored: null as string | null,
  update: vi.fn(),
  confirm: vi.fn(async (_message: string) => true),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the scoped hooks read the live environment store and settings scope.
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((select?: (settings: unknown) => unknown) => {
    const settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      defaultExecutionEnvironmentId: scoped.stored,
    };
    return select ? select(settings) : settings;
  }) as never,
  useUpdateScopedSettings: () => scoped.update,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the confirmation is a native dialog of the host.
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ dialogs: { confirm: scoped.confirm } })) as never,
}));

function Restore() {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore();
  return (
    <>
      <p>{changedSettingLabels.join(", ")}</p>
      <button type="button" onClick={() => void restoreDefaults()}>
        restore
      </button>
    </>
  );
}

function setup({ stored = null as EnvironmentId | null } = {}) {
  scoped.stored = stored;
  scoped.update.mockClear();
  scoped.confirm.mockClear();
  return render(<Restore />);
}

describe("useSettingsRestore (#646 #644/AC-7)", () => {
  it("lists the default execution machine as changed and resets it", async () => {
    await using screen = await setup({ stored: EnvironmentId.make("env-workstation") });
    await expect.element(screen.getByText("Default execution machine")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "restore" }));
    await expect
      .poll(() => scoped.update.mock.lastCall?.[0])
      .toMatchObject({ defaultExecutionEnvironmentId: null });
  });
});
