import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTransientError,
  SshConnectionProfile,
  SshConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import {
  AuthStandardClientScopes,
  type DesktopBridge,
  type DesktopSshEnvironmentBootstrap,
  type DesktopSshEnvironmentTarget,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { prepareDesktopSshEnvironment } from "~/connection/platform";
import { discardSshRemoteUpdate } from "~/connection/sshRemoteUpdate";
import type { EnvironmentPresentation } from "~/state/environments";
import { act, render } from "../../../test/render";
import { ConnectionsSettings } from "./ConnectionsSettings";

// The approved wireframe is docs/wireframes/environment-update-failed.wireframe.html. Page-level
// because only the desktop learns of a failed update, and scenarios cannot supply window.desktopBridge.
const shared = vi.hoisted(() => ({
  environments: [] as unknown[],
  connectionStates: new Map<string, unknown>(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- saved environments come from live connections.
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments: shared.environments as EnvironmentPresentation[],
    presentationById: new Map(),
  }),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- a failed connection state comes from a live supervisor.
vi.mock(import("../../connection/catalog"), async (original) => {
  const module = await original();
  const stateAtom = Atom.family((environmentId: string) =>
    Atom.make(() => AsyncResult.success(shared.connectionStates.get(environmentId))),
  );
  return {
    ...module,
    environmentCatalog: {
      ...module.environmentCatalog,
      stateAtom: stateAtom as unknown as typeof module.environmentCatalog.stateAtom,
    },
  };
});

const TARGET_VERSION = "0.13.0";
const LOG_PATH = "~/.ahrena-code/ssh-launch/3f9a1c7e2b4d/service.log";
const FAILED = `Update failed: ${TARGET_VERSION} was not installed`;
const noAnswer = (label: string) => `Ahrena Code on ${label} did not answer`;

const failedUpdate = {
  status: "update-failed" as const,
  targetVersion: TARGET_VERSION,
  logPath: LOG_PATH,
};

interface Machine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly target: DesktopSshEnvironmentTarget;
}

/** Each test names its own machines, so a report kept by the app cannot leak between tests. */
function machine(label: string): Machine {
  return {
    environmentId: EnvironmentId.make(label),
    label,
    target: { alias: label, hostname: label, username: "deploy", port: null },
  };
}

function listEnvironment(input: Machine, phase: "connected" | "unreachable") {
  const { environmentId, label, target } = input;
  const connectionId = `ssh:${label}`;
  const failure = new ConnectionTransientError({
    reason: "remote-unavailable",
    detail: "The SSH host did not answer.",
  });
  const state: SupervisorConnectionState =
    phase === "connected"
      ? { ...AVAILABLE_CONNECTION_STATE, phase: "connected" }
      : { ...AVAILABLE_CONNECTION_STATE, phase: "backoff", attempt: 3, lastFailure: failure };
  shared.connectionStates.set(environmentId, state);
  shared.environments.push({
    environmentId,
    label,
    displayUrl: null,
    relayManaged: false,
    pinned: false,
    entry: {
      target: new SshConnectionTarget({ environmentId, label, connectionId }),
      profile: Option.some(
        new SshConnectionProfile({ connectionId, environmentId, label, target }),
      ),
      enabled: true,
    },
    connection:
      phase === "connected"
        ? { phase: "connected", error: null, traceId: null }
        : { phase: "reconnecting", error: failure.detail, traceId: null },
    refusedRouteIds: [],
    serverConfig: null,
  } satisfies EnvironmentPresentation);
}

/**
 * A desktop whose SSH launch reports a failed update for the machines named in `failing`, and
 * whose launch fails outright, keeping the report, for those named in `notBack`.
 */
function installDesktop(failing: ReadonlyArray<Machine>, notBack: ReadonlyArray<Machine> = []) {
  shared.environments = [];
  shared.connectionStates.clear();
  const previous = window.desktopBridge;
  const bootstrap = (
    target: DesktopSshEnvironmentTarget,
    failed: boolean,
  ): DesktopSshEnvironmentBootstrap => ({
    target,
    httpBaseUrl: `http://${target.alias}.invalid`,
    wsBaseUrl: `ws://${target.alias}.invalid/ws`,
    pairingToken: "test-pairing-token",
    ...(failed ? { remoteUpdate: failedUpdate } : {}),
  });
  const named = (machines: ReadonlyArray<Machine>, target: DesktopSshEnvironmentTarget) =>
    machines.some((entry) => entry.target.alias === target.alias);
  const ensureSshEnvironment = vi.fn<DesktopBridge["ensureSshEnvironment"]>(async (target) => {
    if (named(notBack, target)) throw new Error("The remote server did not come back.");
    return bootstrap(target, named(failing, target));
  });
  const bridge: Partial<DesktopBridge> = {
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
    getClientSettings: async () => null,
    ensureSshEnvironment,
    getSshEnvironmentRemoteUpdateFailure: async (target) =>
      named(notBack, target) ? failedUpdate : null,
    disconnectSshEnvironment: async () => {},
    fetchSshEnvironmentDescriptor: async (httpBaseUrl) => {
      const label = new URL(httpBaseUrl).hostname.replace(".invalid", "");
      return {
        environmentId: EnvironmentId.make(label),
        label,
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.12.0",
        capabilities: { repositoryIdentity: true },
      };
    },
    bootstrapSshBearerSession: async () => ({
      access_token: "test-access-token",
      issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
      token_type: "Bearer",
      expires_in: 3600,
      scope: AuthStandardClientScopes.join(" "),
    }),
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    ensureSshEnvironment,
    /** The connection's own SSH preparation, which is where the app receives the report. */
    connect: (input: Machine) =>
      act(() =>
        // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- the browser test renders outside Effect.
        Effect.runPromiseExit(
          prepareDesktopSshEnvironment(bridge as DesktopBridge, {
            target: input.target,
            expectedEnvironmentId: input.environmentId,
          }),
        ),
      ),
    /** Holds the next SSH launch open; the returned call finishes it with no failed update. */
    holdNextLaunch: (input: Machine) => {
      const launch = Promise.withResolvers<DesktopSshEnvironmentBootstrap>();
      ensureSshEnvironment.mockImplementationOnce(() => launch.promise);
      return () => act(async () => launch.resolve(bootstrap(input.target, false)));
    },
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
}

it.each(["connected", "unreachable"] as const)(
  "#940/AC-1 shows the failed update and its target version while %s",
  async (phase) => {
    const box = machine(`ac1-${phase}`);
    using desktop = installDesktop([box]);
    listEnvironment(box, phase);
    await desktop.connect(box);
    await using screen = await render(<ConnectionsSettings view="environments" />);

    await expect.element(screen.getByText(FAILED)).toBeVisible();
    await expect.element(screen.getByText(noAnswer(box.label))).not.toBeInTheDocument();
  },
);

it("#940/AC-2 tries the update again, shows progress and returns to normal", async () => {
  const box = machine("ac2-box");
  using desktop = installDesktop([box]);
  listEnvironment(box, "connected");
  await desktop.connect(box);
  await using screen = await render(<ConnectionsSettings view="environments" />);
  const tryAgain = screen.getByRole("button", { name: "Try again" });
  await expect.element(tryAgain).toBeVisible();
  const launches = desktop.ensureSshEnvironment.mock.calls.length;
  const finish = desktop.holdNextLaunch(box);

  await userEvent.click(tryAgain);

  await expect.element(screen.getByText(`Updating to ${TARGET_VERSION}…`)).toBeVisible();
  await expect.element(tryAgain).not.toBeInTheDocument();
  expect(desktop.ensureSshEnvironment).toHaveBeenCalledTimes(launches + 1);
  await finish();
  await expect.element(screen.getByText(`Updating to ${TARGET_VERSION}…`)).not.toBeInTheDocument();
  await expect.element(screen.getByText(FAILED)).not.toBeInTheDocument();
});

it("#940/AC-3 names the service log on the remote host", async () => {
  const box = machine("ac3-box");
  using desktop = installDesktop([box]);
  listEnvironment(box, "connected");
  await desktop.connect(box);
  await using screen = await render(<ConnectionsSettings view="environments" />);

  await expect.element(screen.getByText(LOG_PATH)).toBeVisible();
});

it("#940/AC-4 keeps an unreachable machine as it is beside one whose update failed", async () => {
  const failed = machine("ac4-failed");
  const down = machine("ac4-down");
  using desktop = installDesktop([failed]);
  listEnvironment(failed, "connected");
  listEnvironment(down, "unreachable");
  await desktop.connect(failed);
  await desktop.connect(down);
  await using screen = await render(<ConnectionsSettings view="environments" />);

  await expect.element(screen.getByText(noAnswer(down.label))).toBeVisible();
  // Exactly one row reports a failed update.
  await expect.element(screen.getByText(FAILED)).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" }).elements()).toHaveLength(1);
});

it("#940/AC-1 shows the failed update when the server did not come back", async () => {
  const box = machine("ac1-not-back");
  using desktop = installDesktop([], [box]);
  listEnvironment(box, "unreachable");
  await desktop.connect(box);
  await using screen = await render(<ConnectionsSettings view="environments" />);

  await expect.element(screen.getByText(FAILED)).toBeVisible();
  await expect.element(screen.getByText(LOG_PATH)).toBeVisible();
  await expect.element(screen.getByText(noAnswer(box.label))).not.toBeInTheDocument();
});

it("#940/AC-6 has no accessibility violation in the update-failed state", async () => {
  const box = machine("ac6-box");
  using desktop = installDesktop([box]);
  listEnvironment(box, "connected");
  await desktop.connect(box);
  await using screen = await render(<ConnectionsSettings view="environments" />);
  await expect.element(screen.getByText(FAILED)).toBeVisible();

  expect(await auditAccessibility(screen.container)).toEqual([]);
});

it("#1305/AC-1 offers Retry and Dismiss beside a failed update", async () => {
  const box = machine("ac1305-retry");
  using desktop = installDesktop([box]);
  listEnvironment(box, "connected");
  await desktop.connect(box);
  await using screen = await render(<ConnectionsSettings view="environments" />);

  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Dismiss" })).toBeVisible();
});

it("#1305/AC-2 dismissing a failed update clears it", async () => {
  const box = machine("ac1305-dismiss");
  using desktop = installDesktop([box]);
  listEnvironment(box, "connected");
  await desktop.connect(box);
  await using screen = await render(<ConnectionsSettings view="environments" />);
  await expect.element(screen.getByText(FAILED)).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

  await expect.element(screen.getByText(FAILED)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Try again" })).not.toBeInTheDocument();
});

it("#1305/AC-2 discards a failure kept for an environment that is no longer saved", async () => {
  const box = machine("ac1305-relinked");
  using desktop = installDesktop([box]);
  listEnvironment(box, "connected");
  await desktop.connect(box);
  discardSshRemoteUpdate(box.environmentId);
  await using screen = await render(<ConnectionsSettings view="environments" />);

  await expect.element(screen.getByText(box.label)).toBeVisible();
  await expect.element(screen.getByText(FAILED)).not.toBeInTheDocument();
});
