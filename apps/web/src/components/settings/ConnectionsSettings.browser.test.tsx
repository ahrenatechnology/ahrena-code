import { DEFAULT_CLIENT_SETTINGS, type DesktopBridge } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { ConnectionsSettings } from "./ConnectionsSettings";

// Red on purpose until the contract layer wires the desktop VPN and AWS modules. Page-level, not a
// scripts/scenarios test: the sections gate on window.desktopBridge, which scenarios cannot supply.
// The pushed state shapes are the wireframe's assumptions A3 and A6, to be replaced by the real types.
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      ...DEFAULT_CLIENT_SETTINGS,
      localVpnIntegrationEnabled: true,
      cloudConnectionsEnabled: true,
    }),
}));

type Push = (state: unknown) => void;

function installDesktop(input: { vpn?: unknown; aws?: unknown }) {
  const previous = window.desktopBridge;
  const push: { vpn?: Push; aws?: Push } = {};
  const controlVpn = vi.fn(async () => input.vpn);
  const controlAws = vi.fn(async () => input.aws);
  const bridge = {
    getLocalEnvironmentEnabled: () => true,
    getVpnState: async () => input.vpn,
    refreshVpnState: async () => input.vpn,
    controlVpn,
    onVpnState: (listener: Push) => {
      push.vpn = listener;
      return () => {};
    },
    getAwsState: async () => input.aws,
    refreshAwsState: async () => input.aws,
    controlAws,
    onAwsState: (listener: Push) => {
      push.aws = listener;
      return () => {};
    },
  } as unknown as DesktopBridge;
  window.desktopBridge = bridge;
  return {
    push,
    controlVpn,
    controlAws,
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
}

const vpnProfile = {
  name: "empresa-prod",
  file: "empresa-prod.ovpn",
  importedAt: "2026-12-18T12:00:00.000Z",
  needsCredentials: true,
  needsVerificationCode: false,
  federated: false,
};
const vpnState = (phase: "disconnected" | "connecting" | "connected") => ({
  status: "available",
  checkedAt: "2026-12-19T14:14:00.000Z",
  helper: "approved",
  environments: [],
  bindings: [],
  profiles: [
    {
      ...vpnProfile,
      state: phase,
      phase,
      ip: phase === "connected" ? "10.8.0.14" : null,
      connectedAt: phase === "connected" ? "2026-12-19T14:02:00.000Z" : null,
    },
  ],
});

const awsSession = {
  name: "acme",
  startUrl: "https://acme.awsapps.com/start",
  region: "sa-east-1",
};
const awsState = (row: Record<string, unknown>) => ({
  status: "available",
  profiles: [],
  activeProfile: null,
  problem: null,
  sessions: [{ ...awsSession, ...row }],
});

it("connects an imported VPN profile: credentials, then Conectando, then Conectado with IP and since-time", async () => {
  using desktop = installDesktop({ vpn: vpnState("disconnected") });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  // State 4: the imported profile is listed, idle.
  await expect.element(screen.getByText("empresa-prod", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Desconectado", { exact: true })).toBeVisible();

  // State 5: Conectar asks for the credentials; they go to the desktop and nowhere else.
  await userEvent.click(screen.getByRole("button", { name: "Conectar", exact: true }));
  await userEvent.fill(screen.getByLabelText("Nome de usuário"), "maria");
  await userEvent.fill(screen.getByLabelText("Senha"), "not-a-real-password");
  await userEvent.click(
    screen.getByRole("dialog").getByRole("button", { name: "Conectar", exact: true }),
  );
  expect(desktop.controlVpn).toHaveBeenCalledOnce();
  expect(JSON.stringify(desktop.controlVpn.mock.calls[0])).toContain("empresa-prod");

  // State 6, then State 7: the desktop pushes the tunnel coming up, then up.
  await act(async () => desktop.push.vpn?.(vpnState("connecting")));
  await expect.element(screen.getByText("Conectando", { exact: true })).toBeVisible();
  await act(async () => desktop.push.vpn?.(vpnState("connected")));
  await expect.element(screen.getByText("Conectado", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/IP 10\.8\.0\.14 · conectado desde as/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Desconectar", exact: true }))
    .toBeVisible();
});

it("signs an expired AWS session in again with the device code, then shows CONTA E PAPEL and the expiry", async () => {
  using desktop = installDesktop({
    aws: awsState({ state: "expired", expiredAt: "2026-12-19T12:15:00.000Z" }),
  });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  // State 18: the session is listed as expired, with its one next step.
  await expect.element(screen.getByText("acme", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Expirada", { exact: true })).toBeVisible();

  // State 15: Entrar starts the sign-in; the row waits with the device code.
  await userEvent.click(screen.getByRole("button", { name: "Entrar", exact: true }));
  expect(desktop.controlAws).toHaveBeenCalledOnce();
  expect(JSON.stringify(desktop.controlAws.mock.calls[0])).toContain("acme");
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        state: "signing-in",
        userCode: "ABCD-EFGH",
        verificationUri: "https://device.sso.sa-east-1.amazonaws.com/",
        codeExpiresAt: "2026-12-19T14:25:00.000Z",
      }),
    ),
  );
  await expect.element(screen.getByText("Aguardando você", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Copiar código", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Abrir navegador", exact: true }))
    .toBeVisible();

  // State 16: after the browser step, the account and role are picked from what AWS lists.
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        state: "choosing",
        accounts: [{ id: "123456789012", name: "acme-producao" }],
        roles: ["AdministratorAccess", "ReadOnlyAccess"],
      }),
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: "Continuar", exact: true }))
    .toBeVisible();

  // State 17: signed in, with the account and role in use and when the session expires.
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        state: "valid",
        account: { id: "123456789012", name: "acme-producao" },
        role: "AdministratorAccess",
        expiresAt: "2026-12-19T22:02:00.000Z",
      }),
    ),
  );
  await expect.element(screen.getByText("CONTA E PAPEL", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Válida", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/acme-producao · AdministratorAccess/)).toBeVisible();
  await expect.element(screen.getByText(/expira às/)).toBeVisible();
});
