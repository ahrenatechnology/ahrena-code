import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import { ThreadReconnectCard, type ThreadReconnectCardProps } from "./ThreadReconnectCard";

// Set to a folder under `__screenshots__` (gitignored) to write each state as a PNG.
const SHOTS = import.meta.env.VITE_RECONNECT_SHOTS_DIR as string | undefined;

const DEVICE_CODE = {
  userCode: "ABCD-EFGH",
  verificationUri: "https://example-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH",
};

const props = (overrides: Partial<ThreadReconnectCardProps> = {}): ThreadReconnectCardProps => ({
  kind: "aws-login-expired",
  machineLabel: "Workstation",
  deviceCode: null,
  busy: false,
  supported: true,
  onSignInAndReconnect: vi.fn(),
  onReconnectTunnel: vi.fn(),
  onDismiss: undefined,
  ...overrides,
});

const shoot = async (name: string) => {
  if (SHOTS === undefined) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

describe("ThreadReconnectCard", () => {
  it("#880/AC-2 shows the device code and the verification URL in plain sight", async () => {
    await using screen = await render(
      <div className="w-[380px] p-2">
        <ThreadReconnectCard {...props({ deviceCode: DEVICE_CODE, busy: true })} />
      </div>,
    );
    await expect.element(page.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: DEVICE_CODE.verificationUri }))
      .toBeVisible();
    expect(document.querySelector("input[type=password]")).toBeNull();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await shoot("reconnect-card-aws-device-code");
  });

  it("#880/AC-2 offers Sign in and reconnect on an expired AWS login", async () => {
    const onSignInAndReconnect = vi.fn();
    await using _screen = await render(
      <div className="w-[380px] p-2">
        <ThreadReconnectCard {...props({ onSignInAndReconnect })} />
      </div>,
    );
    await userEvent.click(page.getByRole("button", { name: "Sign in and reconnect" }));
    expect(onSignInAndReconnect).toHaveBeenCalledOnce();
    await shoot("reconnect-card-aws-expired");
  });

  it("#880/AC-2 offers Reconnect tunnel when the tunnel dropped", async () => {
    const onReconnectTunnel = vi.fn();
    await using screen = await render(
      <div className="w-[380px] p-2">
        <ThreadReconnectCard {...props({ kind: "tunnel-down", onReconnectTunnel })} />
      </div>,
    );
    await userEvent.click(page.getByRole("button", { name: "Reconnect tunnel" }));
    expect(onReconnectTunnel).toHaveBeenCalledOnce();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await shoot("reconnect-card-tunnel-down");
  });

  it("#880/AC-6 says where to reconnect on a client without the desktop bridge", async () => {
    await using _screen = await render(
      <div className="w-[380px] p-2">
        <ThreadReconnectCard {...props({ supported: false })} />
      </div>,
    );
    await expect
      .element(page.getByText("Reconnect from the Ahrena Code desktop app."))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Sign in and reconnect" }).query()).toBeNull();
    await shoot("reconnect-card-unsupported");
  });

  it("#880/AC-2 renders the pt-BR copy from the catalog", async () => {
    await using _screen = await render(
      <div className="w-[380px] p-2">
        <ThreadReconnectCard {...props()} />
      </div>,
      { locale: "pt-BR" },
    );
    await expect.element(page.getByRole("button", { name: "Entrar e reconectar" })).toBeVisible();
    await shoot("reconnect-card-aws-expired-pt-BR");
  });
});
