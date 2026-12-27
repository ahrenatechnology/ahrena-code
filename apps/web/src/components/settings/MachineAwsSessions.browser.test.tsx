// Named for MachineAwsSessions.tsx (docs/wireframes/machine-aws-sessions.md).
// The whole app renders at /settings/connections; the fake layers are the socket (test/fakeEnvironment.ts)
// and the desktop bridge (the Mac's sessions), which a scripts/scenarios test cannot supply.
import "../../index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_CLIENT_SETTINGS,
  WS_METHODS,
  type DesktopAwsAction,
  type DesktopAwsState,
  type DesktopBridge,
  type MachineAwsConnector,
  type MachineAwsSession,
  type MachineAwsSessionLogin,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { formatShortTimestamp } from "~/timestampFormat";
import { auditAccessibility } from "../../../test/axe";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- page-level test with a stand-in desktop bridge and the socket as the only fake layer; scenarios cannot supply window.desktopBridge.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{
        readonly ConnectionDriver: import("effect/Context").Key<unknown, FakeDriver>;
      }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

// The connected environment is named by the fake's descriptor; the Mac is worded by the screen.
const MACHINE = "Render scenarios";
const SESSION = "acme";
const PORTAL_HOST = "example-portal.awsapps.com";
const VERIFICATION_URI = `https://${PORTAL_HOST}/start/#/device?user_code=ABCD-EFGH`;
const USER_CODE = "ABCD-EFGH";
const MAC_EXPIRES_AT = "2100-01-01T22:02:00.000Z";
const WORKSTATION_EXPIRED_AT = "2026-12-19T09:15:00.000Z";
const ACCOUNT_ID = "123456789012";
const ROLE_NAME = "AdministratorAccess";
const WORKSTATION_NEW_EXPIRY = "2100-01-01T21:44:00.000Z";

const IDLE_LOGIN = {
  state: "idle",
  mode: null,
  startedAt: null,
  endedAt: null,
  timeoutSeconds: 300,
  exitCode: null,
} satisfies MachineAwsSessionLogin;
const RUNNING_LOGIN = {
  ...IDLE_LOGIN,
  state: "running",
  mode: "device-code",
  startedAt: "2026-12-19T14:00:00.000Z",
} satisfies MachineAwsSessionLogin;
const DEVICE_CODE = {
  verificationUri: VERIFICATION_URI,
  userCode: USER_CODE,
  // Far ahead, so the code is still on screen whenever the test reads it.
  expiresAt: "2100-01-01T00:10:00.000Z",
};

const workstationSession = (
  state: "valid" | "expired",
  login: MachineAwsSessionLogin,
  expiresAt: string,
): MachineAwsSession => ({
  name: SESSION,
  kind: "sso-session",
  startUrlHost: PORTAL_HOST,
  region: "us-east-2",
  loginSupported: true,
  state,
  expiresAt,
  checkedAt: "2026-12-19T14:00:00.000Z",
  profiles: [
    { name: "acme-admin", region: "us-east-2", accountId: ACCOUNT_ID, roleName: ROLE_NAME },
  ],
  login,
});
const workstationAnswer = (sessions: MachineAwsConnector["sessions"]): MachineAwsConnector => ({
  state: "valid",
  cli: { found: true, version: 2, deviceCodeSupported: true },
  configFile: { status: "ok" },
  sessions,
  outOfScope: [],
});

const macState: DesktopAwsState = {
  status: "idle",
  sessions: [
    {
      id: SESSION,
      setup: { startUrl: `https://${PORTAL_HOST}/start`, region: "us-east-2" },
      status: "valid",
      expiresAt: MAC_EXPIRES_AT,
      profiles: [],
      activeProfile: null,
      problem: null,
    },
  ],
  outOfScope: [],
  flow: null,
  problem: null,
};

/** The Mac's sessions arrive over the desktop bridge, which reports no environment of its own. */
function installDesktop() {
  const previous = window.desktopBridge;
  const controlAws = vi.fn(async (_action: DesktopAwsAction) => macState);
  const openExternal = vi.fn(async (_url: string) => true);
  const idleSsm = {
    status: "idle" as const,
    connections: [],
    problem: null,
    storeUnreadable: false,
  };
  const bridge: Partial<DesktopBridge> = {
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
    getClientSettings: async () => null,
    getAwsState: async () => macState,
    refreshAwsState: async () => macState,
    controlAws,
    onAwsState: () => () => {},
    getSsmState: async () => idleSsm,
    refreshSsmState: async () => idleSsm,
    controlSsm: async () => idleSsm,
    onSsmState: () => () => {},
    openExternal,
  };
  // The app subscribes to many unrelated desktop events (menu, quit hint, updates); each `on*` is a no-op here.
  window.desktopBridge = new Proxy(bridge, {
    get: (target, key) =>
      key in target
        ? target[key as keyof typeof target]
        : typeof key === "string" && /^on[A-Z]/.test(key)
          ? () => () => {}
          : undefined,
  }) as DesktopBridge;
  return {
    controlAws,
    openExternal,
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
}

/** A saved connection to another machine: the desktop with no environment of its own lists only these. */
async function connectEnvironment() {
  const connectionId = "render-connection";
  const route = { connectionId, environmentId: ENVIRONMENT_ID, label: MACHINE };
  // At startup the app briefly lists the fake server as this computer's own and then drops it; a
  // registration made in between is ignored.
  const dropped = Promise.withResolvers<void>();
  const settle = () => {
    const { entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    if (!entries.has(ENVIRONMENT_ID)) dropped.resolve();
  };
  const unsubscribe = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, settle);
  settle();
  await dropped.promise;
  unsubscribe();
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget(route),
      profile: new BearerConnectionProfile({
        ...route,
        httpBaseUrl: window.location.origin,
        wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
      }),
      credential: new BearerConnectionCredential({ token: "fixture" }),
    }),
  );
  return {
    [Symbol.asyncDispose]: async () => {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, ENVIRONMENT_ID);
    },
  };
}

// The app's cold start is loading this page's lazy route chunks: paid here, so no case's time limit covers it.
const coldRouter = getRouter(createMemoryHistory({ initialEntries: ["/settings/connections"] }));
await Promise.all(
  coldRouter
    .getMatchedRoutes("/settings/connections")
    .matchedRoutes.map((route) => coldRouter.loadRouteChunk(route)),
);

const openAwsSettings = async () => {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    cloudConnectionsEnabled: true,
    language: "pt-BR",
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/settings/connections"] }));
  await router.load();
  return render(<AppRoot router={router} />, { router: false, locale: "pt-BR" });
};

const rowOf = (machine: string) => page.getByRole("row", { name: new RegExp(machine) });
const time = (iso: string) => formatShortTimestamp(iso, DEFAULT_CLIENT_SETTINGS.timestampFormat);
const stateCell = (machine: string, state: string) =>
  rowOf(machine).getByRole("cell", { name: state, exact: true });
// A substring match: the cell words the time as `expira às {time}` or `expirou às {time}`.
const expiryCell = (machine: string, iso: string) =>
  rowOf(machine).getByRole("cell", { name: time(iso), exact: false });

it("#550/AC-1 lists the Mac's session and a connected environment's, each with its machine, state and expiry", async () => {
  using _fake = installFakeEnvironment([]);
  using _desktop = installDesktop();
  using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () =>
    Effect.succeed(
      workstationAnswer([workstationSession("expired", IDLE_LOGIN, WORKSTATION_EXPIRED_AT)]),
    ),
  );
  await using _app = await openAwsSettings();
  await using _environment = await connectEnvironment();

  // By text, not by role: a `th` without `scope` is a `cell` to the browser's role engine, never a `columnheader`.
  for (const header of ["MÁQUINA", "SESSÃO", "CONTA E PAPEL", "ESTADO", "EXPIRA"]) {
    await expect.element(page.getByText(header, { exact: true })).toBeVisible();
  }
  const mac = rowOf("Este Mac");
  // The Mac has no active profile, so its account and role cell is the dash (as today's `-`, per the wireframe).
  await expect.element(mac.getByRole("cell", { name: "—", exact: true })).toBeVisible();
  await expect.element(stateCell("Este Mac", "Válida")).toBeVisible();
  await expect.element(expiryCell("Este Mac", MAC_EXPIRES_AT)).toBeVisible();
  await expect.element(mac.getByRole("button", { name: "Entrar", exact: true })).toBeVisible();
  const workstation = rowOf(MACHINE);
  await expect
    .element(workstation.getByRole("cell", { name: `${ACCOUNT_ID} · ${ROLE_NAME}`, exact: true }))
    .toBeVisible();
  await expect.element(stateCell(MACHINE, "Expirada")).toBeVisible();
  await expect.element(expiryCell(MACHINE, WORKSTATION_EXPIRED_AT)).toBeVisible();
  await expect
    .element(workstation.getByRole("button", { name: "Entrar de novo", exact: true }))
    .toBeVisible();
});

it("#550/AC-2 signs in on the environment, shows its link and code until it completes, then shows the new expiry", async () => {
  using _fake = installFakeEnvironment([]);
  using desktop = installDesktop();
  let answer = workstationAnswer([
    workstationSession("expired", IDLE_LOGIN, WORKSTATION_EXPIRED_AT),
  ]);
  const signIn = Promise.withResolvers<void>();
  const started = vi.fn();
  using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () => Effect.sync(() => answer));
  using _start = answerRpc(WS_METHODS.machineAwsSignInStart, (input) =>
    Effect.sync(() => {
      started(input);
      answer = workstationAnswer([
        workstationSession("expired", RUNNING_LOGIN, WORKSTATION_EXPIRED_AT),
      ]);
      return { status: "started", login: { ...RUNNING_LOGIN, deviceCode: DEVICE_CODE } };
    }),
  );
  using _wait = answerRpc(WS_METHODS.machineAwsSignInWait, () =>
    Effect.promise(() => signIn.promise).pipe(
      Effect.map(() => {
        answer = workstationAnswer([
          workstationSession("valid", IDLE_LOGIN, WORKSTATION_NEW_EXPIRY),
        ]);
        return {
          login: {
            ...IDLE_LOGIN,
            state: "succeeded",
            endedAt: "2026-12-19T14:02:00.000Z",
            exitCode: 0,
            deviceCode: null,
          },
        };
      }),
    ),
  );
  await using app = await openAwsSettings();
  await using _environment = await connectEnvironment();

  await userEvent.click(
    rowOf(MACHINE).getByRole("button", { name: "Entrar de novo", exact: true }),
  );

  // The sign-in runs on the environment, never on the Mac.
  await vi.waitFor(() => expect(started).toHaveBeenCalledExactlyOnceWith({ session: SESSION }));
  expect(desktop.controlAws).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "sign-in" }),
  );
  await expect
    .element(page.getByText(`O login está sendo feito em ${MACHINE}, não neste Mac.`))
    .toBeVisible();
  await expect.element(page.getByText(USER_CODE, { exact: true })).toBeVisible();
  await expect.element(page.getByText(VERIFICATION_URI, { exact: true })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Abrir navegador" }));
  expect(desktop.openExternal).toHaveBeenCalledExactlyOnceWith(VERIFICATION_URI);
  await expect.element(page.getByRole("button", { name: "Cancelar" })).toBeVisible();
  expect(await auditAccessibility(app.container)).toEqual([]);

  signIn.resolve();
  await expect.element(stateCell(MACHINE, "Válida")).toBeVisible();
  await expect.element(expiryCell(MACHINE, WORKSTATION_NEW_EXPIRY)).toBeVisible();
  await expect.element(page.getByText(USER_CODE, { exact: true })).not.toBeInTheDocument();
});

it("#550/AC-1 keeps the other machines' rows when one machine's sessions cannot be read", async () => {
  using _fake = installFakeEnvironment([]);
  using _desktop = installDesktop();
  using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () =>
    Effect.die("machine-read-failure-detail"),
  );
  await using _app = await openAwsSettings();
  await using _environment = await connectEnvironment();

  await expect.element(stateCell("Este Mac", "Válida")).toBeVisible();
  await expect
    .element(page.getByText(`Não foi possível ler as sessões de ${MACHINE}.`, { exact: false }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
  expect(document.body.textContent).not.toContain("machine-read-failure-detail");
});

it("#562/AC-4 reads a machine again on Atualizar instead of showing the answer it already has", async () => {
  using _fake = installFakeEnvironment([]);
  using _desktop = installDesktop();
  let answer = workstationAnswer([
    workstationSession("expired", IDLE_LOGIN, WORKSTATION_EXPIRED_AT),
  ]);
  using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () => Effect.sync(() => answer));
  await using _app = await openAwsSettings();
  await using _environment = await connectEnvironment();
  await expect.element(stateCell(MACHINE, "Expirada")).toBeVisible();

  answer = workstationAnswer([workstationSession("valid", IDLE_LOGIN, WORKSTATION_NEW_EXPIRY)]);
  await userEvent.click(page.getByRole("button", { name: "Atualizar" }));

  await expect.element(stateCell(MACHINE, "Válida")).toBeVisible();
  await expect.element(expiryCell(MACHINE, WORKSTATION_NEW_EXPIRY)).toBeVisible();
});

it("#550/AC-2 releases the environment's held wait when the sign-in is canceled", async () => {
  using _fake = installFakeEnvironment([]);
  using _desktop = installDesktop();
  const held = vi.fn();
  const released = vi.fn();
  using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () =>
    Effect.succeed(
      workstationAnswer([workstationSession("expired", IDLE_LOGIN, WORKSTATION_EXPIRED_AT)]),
    ),
  );
  using _start = answerRpc(WS_METHODS.machineAwsSignInStart, () =>
    Effect.succeed({ status: "started", login: { ...RUNNING_LOGIN, deviceCode: DEVICE_CODE } }),
  );
  using _wait = answerRpc(WS_METHODS.machineAwsSignInWait, () =>
    Effect.suspend(() => {
      held();
      return Effect.never;
    }).pipe(Effect.onInterrupt(() => Effect.sync(released))),
  );
  using _cancel = answerRpc(WS_METHODS.machineAwsSignInCancel, () =>
    Effect.succeed({ login: { ...IDLE_LOGIN, state: "canceled", deviceCode: null } }),
  );
  await using _app = await openAwsSettings();
  await using _environment = await connectEnvironment();
  await userEvent.click(
    rowOf(MACHINE).getByRole("button", { name: "Entrar de novo", exact: true }),
  );
  await vi.waitFor(() => expect(held).toHaveBeenCalled());

  await userEvent.click(page.getByRole("button", { name: "Cancelar" }));

  await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
});

it("#550/AC-2 keeps a refused sign-in's error text off the screen and the console", async () => {
  using _fake = installFakeEnvironment([]);
  using _desktop = installDesktop();
  const machineText = "provider-detail-that-stays-on-the-machine";
  using consoleError = vi.spyOn(console, "error");
  using consoleWarn = vi.spyOn(console, "warn");
  using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () =>
    Effect.succeed(
      workstationAnswer([workstationSession("expired", IDLE_LOGIN, WORKSTATION_EXPIRED_AT)]),
    ),
  );
  using _start = answerRpc(WS_METHODS.machineAwsSignInStart, () => Effect.die(machineText));
  await using _app = await openAwsSettings();
  await using _environment = await connectEnvironment();

  await userEvent.click(
    rowOf(MACHINE).getByRole("button", { name: "Entrar de novo", exact: true }),
  );

  await expect
    .element(page.getByText(`Não foi possível começar o login em ${MACHINE}`))
    .toBeVisible();
  expect(document.body.textContent).not.toContain(machineText);
  expect([...consoleError.mock.calls, ...consoleWarn.mock.calls].flat().join(" ")).not.toContain(
    machineText,
  );
});
