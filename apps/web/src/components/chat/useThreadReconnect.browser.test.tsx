import {
  AuthOrchestrationOperateScope,
  type AuthSessionState,
  DEFAULT_CLIENT_SETTINGS,
  type DesktopBridge,
  type DesktopSsmState,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { environmentSession } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useThreadReconnect } from "./useThreadReconnect";

const tunnel = (state: "down" | "up"): DesktopSsmState => ({
  status: "idle",
  problem: null,
  storeUnreadable: false,
  connections: [
    {
      config: {
        id: "workstation",
        label: "Workstation",
        kind: "ssh-over-ssm",
        sessionId: "acme",
        region: "sa-east-1",
        targetId: "i-0a1b2c3d4e5f67890",
        sshUser: "ubuntu",
        forwards: [{ localPort: 14720, remotePort: 4720, label: "Ahrena Code" }],
      },
      state,
      since: "2026-12-19T06:11:00.000Z",
      ports: [
        {
          localPort: 14720,
          remotePort: 4720,
          label: "Ahrena Code",
          probe: "outside",
          holder: null,
        },
      ],
      cloud: { sessionId: "acme", state: "valid", expiresAt: "2100-01-01T00:00:00.000Z" },
      lastError: null,
      actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
      job: null,
      tunnel: null,
    },
  ],
});

/** A desktop whose tunnel starts down, and a thread command that records instead of sending. */
function installDesktop() {
  const previous = window.desktopBridge;
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const session: AuthSessionState = {
    authenticated: true,
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
    scopes: [AuthOrchestrationOperateScope],
  };
  vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(
    Atom.make(AsyncResult.success(session)),
  );
  const startTurn = vi
    .spyOn(threadEnvironment.startTurn, "run")
    .mockImplementation(() => Effect.succeed({ sequence: 1 }) as never);
  let push: ((value: DesktopSsmState) => void) | undefined;
  const controlSsm = vi.fn(async () => tunnel("down"));
  const bridge: Partial<DesktopBridge> = {
    getAwsState: async () => ({
      status: "idle",
      sessions: [],
      outOfScope: [],
      flow: null,
      problem: null,
    }),
    onAwsState: () => () => {},
    getSsmState: async () => tunnel("down"),
    refreshSsmState: async () => tunnel("down"),
    importSsmSshConfig: async () => ({
      status: "ok",
      hosts: [],
      issues: [],
      skipped: 0,
      proxyCommand: null,
    }),
    controlSsm,
    onSsmState: (listener) => {
      push = listener;
      return () => {};
    },
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    startTurn,
    controlSsm,
    connect: () => act(async () => push?.(tunnel("up"))),
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      vi.restoreAllMocks();
    },
  };
}

/** The agent's last tool call failed on the dropped tunnel. */
const FAILED_CALL = [
  {
    item: {
      id: "tool-1",
      type: "command_execution",
      output: "kex_exchange_identification: Connection closed by remote host",
      exitCode: 255,
    },
  },
];

function Thread({
  id,
  rows = FAILED_CALL,
}: {
  readonly id: string;
  readonly rows?: typeof FAILED_CALL;
}) {
  const items = useThreadReconnect({
    environmentId: EnvironmentId.make("environment-1"),
    threadId: ThreadId.make(id),
    rows,
    httpBaseUrl: "http://127.0.0.1:14720",
    runtimeMode: "full-access",
    canOperate: true,
  });
  return <ComposerBannerStack items={items} detached />;
}

describe("useThreadReconnect", () => {
  it("#880/AC-4 tells the agent once after a reconnect from a tool-result card turns healthy", async () => {
    using desktop = installDesktop();
    await using screen = await render(<Thread id="thread-a" />);

    await screen.getByRole("button", { name: "Reconnect tunnel" }).click();
    expect(desktop.controlSsm).toHaveBeenCalled();
    await desktop.connect();
    await desktop.connect();

    expect(desktop.startTurn).toHaveBeenCalledTimes(1);
    expect(desktop.startTurn.mock.lastCall?.[1]).toMatchObject({
      input: {
        threadId: "thread-a",
        message: { text: "The connection is back. Continue where you stopped." },
      },
    });
  });

  it("sends nothing when another thread is the one that turns healthy", async () => {
    using desktop = installDesktop();
    await using screen = await render(<Thread id="thread-a" />);

    await screen.getByRole("button", { name: "Reconnect tunnel" }).click();
    await screen.rerender(<Thread id="thread-b" />);
    await desktop.connect();

    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
    expect(desktop.startTurn).not.toHaveBeenCalled();
  });

  it("#880/AC-4 sends nothing after a reconnect from a proactive card no agent hit", async () => {
    using desktop = installDesktop();
    await using screen = await render(<Thread id="thread-a" rows={[]} />);

    await screen.getByRole("button", { name: "Reconnect tunnel" }).click();
    expect(desktop.controlSsm).toHaveBeenCalled();
    await desktop.connect();

    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
    expect(desktop.startTurn).not.toHaveBeenCalled();
  });

  it("sends nothing on a healthy edge nobody asked for", async () => {
    using desktop = installDesktop();
    await using screen = await render(<Thread id="thread-a" />);

    await expect.element(screen.getByRole("button", { name: "Reconnect tunnel" })).toBeVisible();
    await desktop.connect();

    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
    expect(desktop.startTurn).not.toHaveBeenCalled();
  });
});
