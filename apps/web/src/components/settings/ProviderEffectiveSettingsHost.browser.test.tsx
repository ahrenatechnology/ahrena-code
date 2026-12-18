import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderEffectiveSettings,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

// The popup sits above the sheet's backdrop only with the app's styles. (#286)
import "~/index.css";

import { render } from "../../../test/render";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ProviderEffectiveSettingsHost,
  useOpenProviderEffectiveSettings,
} from "./ProviderEffectiveSettingsHost";

const environmentId = EnvironmentId.make("env-1");
const instanceId = ProviderInstanceId.make("claude");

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

const mocks = vi.hoisted(() => ({
  scopes: new Set<string>(),
  read: vi.fn(),
  persist: vi.fn(),
}));

// Spied, not replaced: the settings and session modules pull in atoms other imports need. (#286)
vi.mock(import("../../hooks/useSettings"), { spy: true });
vi.mock(import("../../state/session"), { spy: true });
vi.mock(import("../../state/use-atom-command"), { spy: true });

/** Resets the state the spied hooks read; every test starts here. (#286) */
function setup(scopes: ReadonlyArray<string>): void {
  mocks.scopes = new Set(scopes);
  mocks.read.mockReset();
  mocks.read.mockResolvedValue({ _tag: "Success", value: settings });
  mocks.persist.mockReset();
  vi.mocked(useEnvironmentSettings).mockReturnValue({
    providerInstances: { claude: { driver: "claude", config: { autoCompactWindow: "300000" } } },
  } as never);
  vi.mocked(usePersistEnvironmentProviderInstanceMutation).mockReturnValue(mocks.persist as never);
  vi.mocked(useEnvironmentScope).mockImplementation((_environmentId, scope) =>
    mocks.scopes.has(scope),
  );
  vi.mocked(useAtomCommand).mockReturnValue(mocks.read as never);
}

function OpenButton() {
  const open = useOpenProviderEffectiveSettings();
  return (
    <button
      type="button"
      onClick={(event) =>
        open?.(
          { instanceId, driver: ProviderDriverKind.make("claude"), providerLabel: "Claude" },
          event.currentTarget,
        )
      }
    >
      Open settings
    </button>
  );
}

function hostWith(connected: boolean) {
  return (
    <ProviderEffectiveSettingsHost
      environmentId={environmentId}
      environmentLabel="This Mac"
      connected={connected}
    >
      <OpenButton />
    </ProviderEffectiveSettingsHost>
  );
}

function OutsideProbe() {
  return <p>{useOpenProviderEffectiveSettings() === null ? "no host" : "has host"}</p>;
}

describe("ProviderEffectiveSettingsHost", () => {
  it("#286/AC-2 keeps the sheet and its last values when the connection drops", async () => {
    setup([AuthSettingsWriteScope, AuthProvidersManageScope]);
    await using screen = await render(hostWith(true));
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await expect.element(page.getByText("opus", { exact: true })).toBeVisible();
    expect(mocks.read).toHaveBeenCalledWith({ environmentId, input: { instanceId } });

    await screen.rerender(hostWith(false));

    await expect.element(page.getByRole("dialog", { name: "Settings of Claude" })).toBeVisible();
    await expect.element(page.getByText("opus", { exact: true })).toBeVisible();
    await expect.element(page.getByText("no connection", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Edit" })).toBeDisabled();
  });

  it.each([
    {
      label: "both scopes",
      scopes: [AuthSettingsWriteScope, AuthProvidersManageScope],
      edits: true,
    },
    { label: "only settings write", scopes: [AuthSettingsWriteScope], edits: false },
    { label: "only providers manage", scopes: [AuthProvidersManageScope], edits: false },
  ])("#286/AC-2 allows editing only with both scopes: $label", async ({ scopes, edits }) => {
    setup(scopes);
    await using screen = await render(hostWith(true));
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await expect.element(page.getByText("opus", { exact: true })).toBeVisible();

    const edit = page.getByRole("button", { name: "Edit" });
    if (edits) await expect.element(edit).toBeVisible();
    else await expect.element(edit).not.toBeInTheDocument();
  });

  it("#286/AC-2 gives no way to open the sheet outside a host", async () => {
    setup([]);
    await using screen = await render(<OutsideProbe />);

    await expect.element(screen.getByText("no host")).toBeVisible();
  });
});
