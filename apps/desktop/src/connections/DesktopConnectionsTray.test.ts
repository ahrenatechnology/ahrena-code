import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsState,
  type DesktopSsmState,
  type DesktopVpnAction,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopAwsCloud from "../cloud/DesktopAwsCloud.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopVpn from "./DesktopVpn.ts";
import * as DesktopSsm from "./ssm/DesktopSsm.ts";
import * as DesktopConnectionsTray from "./DesktopConnectionsTray.ts";
import { formFor, freePort, IDP_URL, isFree, post } from "./test/vpnSamlFixtures.ts";
import { idleReport, storedProfile } from "./test/vpnFakes.ts";
import { makeHarness, VALID_PROFILE } from "./test/vpnTestHarness.ts";
import * as VpnBrowserSignIn from "./VpnBrowserSignIn.ts";

type Item = {
  type?: string;
  label?: string;
  enabled?: boolean;
  click?: () => void;
  submenu?: Item[];
};
const native = vi.hoisted(() => ({
  menu: [] as Item[],
  destroy: vi.fn(),
  buildError: null as Error | null,
}));
vi.mock("electron", () => ({
  app: { isReady: () => true },
  nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  Menu: {
    buildFromTemplate: (menu: Item[]) => {
      if (native.buildError) throw native.buildError;
      return menu;
    },
  },
  Tray: class {
    setToolTip() {}
    setContextMenu(menu: Item[]) {
      native.menu = menu;
    }
    destroy() {
      native.destroy();
    }
  },
}));

const readyState = (
  connection: DesktopVpnState["profiles"][number]["connection"],
  overrides: Partial<DesktopVpnState["profiles"][number]> = {},
): DesktopVpnState => ({
  status: "ready",
  helper: "approved",
  profiles: [
    {
      id: "atlas",
      name: "Atlas",
      fileName: "atlas.ovpn",
      importedAt: "2026-12-19T08:00:00.000Z",
      federated: false,
      needsCredentials: false,
      credentials: "ask",
      credentialsStored: false,
      connection,
      ...overrides,
    },
  ],
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
});

const noTunnels: DesktopSsmState = {
  status: "idle",
  connections: [],
  problem: null,
  storeUnreadable: false,
};
const awsMock = (sessions: DesktopAwsState["sessions"] = []) =>
  Layer.mock(DesktopAwsCloud.DesktopAwsCloud, {
    getState: Effect.succeed({
      status: "idle" as const,
      sessions,
      outOfScope: [],
      flow: null,
      problem: null,
    }),
  });

const ssmMock = (state: DesktopSsmState) =>
  Layer.mock(DesktopSsm.DesktopSsm, {
    getState: Effect.succeed(state),
    subscribe: () => Effect.void,
  });

it.effect(
  "keeps the tray while Labs is on, even with no window, controls the VPN from it and drops it when Labs is off",
  () =>
    Effect.gen(function* () {
      native.destroy.mockClear();
      let enabled = DEFAULT_CLIENT_SETTINGS.localVpnIntegrationEnabled;
      let state = readyState({ phase: "disconnected" }, { federated: true });
      const actions: DesktopVpnAction[] = [];
      const pushed: DesktopVpnState[] = [];
      const connected = yield* Deferred.make<void>();
      const disconnected = yield* Deferred.make<void>();
      const changes = yield* PubSub.unbounded<void>();
      const subscription = yield* PubSub.subscribe(changes);
      const layer = DesktopConnectionsTray.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(DesktopAssets.DesktopAssets, {
              iconPaths: Effect.succeed({
                png: Option.some("fixture.png"),
                ico: Option.none(),
                icns: Option.none(),
              }),
            }),
            Layer.mock(DesktopWindow.DesktopWindow, { dispatchMenuAction: () => Effect.void }),
            Layer.mock(ElectronWindow.ElectronWindow, {
              sendAll: (channel, value) =>
                Effect.gen(function* () {
                  assert.equal(channel, "desktop:vpn:state");
                  const pushedState = value as DesktopVpnState;
                  pushed.push(pushedState);
                  yield* Deferred.succeed(
                    pushedState.profiles[0]?.connection.phase === "disconnected"
                      ? disconnected
                      : connected,
                    undefined,
                  );
                }),
            }),
            Layer.mock(DesktopClientSettings.DesktopClientSettings, {
              get: Effect.sync(() =>
                Option.some({ ...DEFAULT_CLIENT_SETTINGS, localVpnIntegrationEnabled: enabled }),
              ),
            }),
            awsMock(),
            ssmMock(noTunnels),
            Layer.mock(DesktopVpn.DesktopVpn, {
              getState: Effect.sync(() => state),
              changes: Stream.fromSubscription(subscription),
              control: (action) =>
                Effect.gen(function* () {
                  actions.push(action);
                  state = readyState(
                    action.action === "connect"
                      ? { phase: "awaiting-browser" }
                      : { phase: "disconnected" },
                    { federated: true },
                  );
                  yield* PubSub.publish(changes, undefined);
                  return state;
                }),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const tray = yield* DesktopConnectionsTray.DesktopConnectionsTray;
        yield* tray.configure;
        assert.deepEqual(native.menu, []);
        assert.equal(native.destroy.mock.calls.length, 0);
        enabled = true;
        yield* tray.configure;
        const connect = native.menu
          .find((item) => item.label === "Atlas: Disconnected")
          ?.submenu?.find((item) => item.label === "Connect…");
        assert.isDefined(connect);
        connect?.click?.();
        yield* Deferred.await(connected);
        const waiting = native.menu.find((item) => item.label === "Atlas: Waiting for sign-in");
        assert.isDefined(waiting);
        assert.equal(
          native.menu.some((item) => item.label === "VPN: waiting for browser sign-in"),
          true,
        );
        waiting?.submenu?.find((item) => item.label === "Cancel")?.click?.();
        yield* Deferred.await(disconnected);
        assert.equal(
          native.menu.some((item) => item.label === "Open Connections…"),
          true,
        );
        enabled = false;
        yield* tray.configure;
        assert.equal(native.destroy.mock.calls.length, 1);
        assert.deepEqual(actions, [
          { action: "connect", profileId: "atlas" },
          { action: "disconnect", profileId: "atlas" },
        ]);
        assert.equal(pushed.length >= 2, true);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("logs only named fields when the tray menu cannot be built", () =>
  Effect.gen(function* () {
    const sentinel = "/Users/secret/path";
    const error = new Error(`failed at ${sentinel}`);
    error.stack = `Error: failed\n    at buildMenu (${sentinel}/tray.js:1:1)`;
    native.buildError = error;
    const logged: string[] = [];
    const logger = Logger.make(({ message, logLevel }) => {
      logged.push(JSON.stringify({ logLevel, message }));
    });
    const layer = DesktopConnectionsTray.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(DesktopAssets.DesktopAssets, {
            iconPaths: Effect.succeed({
              png: Option.some("fixture.png"),
              ico: Option.none(),
              icns: Option.none(),
            }),
          }),
          Layer.mock(DesktopWindow.DesktopWindow, {}),
          Layer.mock(ElectronWindow.ElectronWindow, { sendAll: () => Effect.void }),
          Layer.mock(DesktopClientSettings.DesktopClientSettings, {
            get: Effect.succeedSome({
              ...DEFAULT_CLIENT_SETTINGS,
              localVpnIntegrationEnabled: true,
            }),
          }),
          awsMock(),
          ssmMock(noTunnels),
          Layer.mock(DesktopVpn.DesktopVpn, {
            getState: Effect.succeed<DesktopVpnState>({
              status: "ready",
              helper: "approved",
              profiles: [],
              importRefusal: null,
              problem: null,
              environments: [],
              bindings: [],
            }),
            changes: Stream.empty,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      yield* (yield* DesktopConnectionsTray.DesktopConnectionsTray).configure;
    }).pipe(
      Effect.provide(Layer.mergeAll(layer, Logger.layer([logger], { mergeWithExisting: false }))),
      Effect.ensuring(
        Effect.sync(() => {
          native.buildError = null;
        }),
      ),
    );
    assert.lengthOf(logged, 1);
    assert.deepEqual(JSON.parse(logged[0] ?? "{}"), {
      logLevel: "Warn",
      message: ["Could not update connections tray.", { operation: "build-tray-menu" }],
    });
    assert.notMatch(logged[0] ?? "", /secret|stack|buildMenu|tray\.js/);
  }),
);

const databaseState = (): DesktopSsmState =>
  ({
    status: "idle",
    problem: null,
    storeUnreadable: false,
    connections: [
      {
        config: {
          id: "db",
          label: "Database",
          sessionId: "s1",
          region: "us-east-1",
          targetId: "i-0123456789abcdef0",
          kind: "port-forward",
          remotePort: 5432,
        },
        state: "stopped",
        since: null,
        ports: [],
        cloud: { sessionId: "s1", state: "valid", expiresAt: null },
        lastError: null,
        actions: { start: true, stop: false, reconnect: false, loginAndStart: false },
        job: null,
        tunnel: null,
      },
    ],
  }) as DesktopSsmState;

const menuFor = (
  flags: { readonly vpn: boolean; readonly cloud: boolean },
  ssmState: DesktopSsmState,
  awsSessions: DesktopAwsState["sessions"] = [],
) =>
  Effect.gen(function* () {
    native.buildError = null;
    native.menu = [];
    const layer = DesktopConnectionsTray.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(DesktopAssets.DesktopAssets, {
            iconPaths: Effect.succeed({
              png: Option.some("fixture.png"),
              ico: Option.none(),
              icns: Option.none(),
            }),
          }),
          Layer.mock(DesktopWindow.DesktopWindow, {}),
          Layer.mock(ElectronWindow.ElectronWindow, { sendAll: () => Effect.void }),
          Layer.mock(DesktopClientSettings.DesktopClientSettings, {
            get: Effect.succeedSome({
              ...DEFAULT_CLIENT_SETTINGS,
              localVpnIntegrationEnabled: flags.vpn,
              cloudConnectionsEnabled: flags.cloud,
            }),
          }),
          awsMock(awsSessions),
          ssmMock(ssmState),
          Layer.mock(DesktopVpn.DesktopVpn, {
            getState: Effect.succeed(readyState({ phase: "disconnected" })),
            changes: Stream.empty,
          }),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      yield* (yield* DesktopConnectionsTray.DesktopConnectionsTray).configure;
      return native.menu.map((item) => item.label ?? item.type ?? "");
    }).pipe(Effect.provide(layer));
  });

const VPN_LABELS = ["VPN: disconnected", "Atlas: Disconnected", "Open Connections…"];

it.effect("#444/AC-4 lists each SSM connection in the tray without a way to stop it", () =>
  Effect.gen(function* () {
    native.buildError = null;
    const labels = yield* menuFor({ vpn: true, cloud: true }, databaseState());
    assert.include(labels, "Database: Stopped by you");
    const line = native.menu.find((item) => item.label === "Database: Stopped by you");
    assert.isFalse(line?.enabled);
    assert.isUndefined(line?.click);
  }),
);

it.effect("#771/AC-4 takes the expired login's time from the session's cached end", () =>
  Effect.gen(function* () {
    const state = databaseState();
    const failed: DesktopSsmState = {
      ...state,
      connections: state.connections.map((view) => ({
        ...view,
        state: "down",
        lastError: {
          reason: "sso-expired",
          at: "1969-12-31T23:59:00.000Z",
          exitCode: 255,
          holder: null,
          session: null,
        },
      })),
    };
    const labels = yield* menuFor({ vpn: false, cloud: true }, failed, [
      {
        id: "s1",
        setup: { startUrl: "https://acme.awsapps.com/start", region: "us-east-1" },
        status: "valid",
        expiresAt: "1969-12-31T23:00:00.000Z",
        profiles: [],
        activeProfile: null,
        problem: null,
      },
    ]);
    assert.isTrue(labels.some((label) => label.startsWith("  AWS login expired at ")));
  }),
);

it.effect(
  "#444/AC-4 a user with the VPN and the SSM flags on sees both sets of lines in one tray",
  () =>
    Effect.gen(function* () {
      const labels = yield* menuFor({ vpn: true, cloud: true }, databaseState());
      for (const vpnLabel of VPN_LABELS) assert.include(labels, vpnLabel);
      assert.include(labels, "Database: Stopped by you");
      assert.include(labels, "Environments");
      assert.include(labels, "Quit Ahrena Code");
      assert.isBelow(
        labels.indexOf("VPN: disconnected"),
        labels.indexOf("Database: Stopped by you"),
      );
    }),
);

it.effect("#444/AC-4 an SSM-only user gets the tray with the tunnels and no VPN items", () =>
  Effect.gen(function* () {
    const labels = yield* menuFor({ vpn: false, cloud: true }, databaseState());
    assert.include(labels, "Database: Stopped by you");
    assert.include(labels, "Environments");
    for (const vpnLabel of VPN_LABELS) assert.notInclude(labels, vpnLabel);
    assert.isFalse(labels.some((label) => label.startsWith("VPN")));
  }),
);

it.effect("#444/AC-4 a VPN-only user gets the VPN items and no tunnel lines", () =>
  Effect.gen(function* () {
    const labels = yield* menuFor({ vpn: true, cloud: false }, databaseState());
    for (const vpnLabel of VPN_LABELS) assert.include(labels, vpnLabel);
    assert.isFalse(labels.some((label) => label.startsWith("Database")));
  }),
);

it.effect("#444/AC-4 with both flags off there is no tray", () =>
  Effect.gen(function* () {
    native.destroy.mockClear();
    const labels = yield* menuFor({ vpn: false, cloud: false }, databaseState());
    assert.deepEqual(labels, []);
  }),
);

const federatedProfile = `${VALID_PROFILE}\nauth-federate\nauth-user-pass`;

// The tray over the real VPN module and the real browser sign-in; only the browser, the window and
// the helper are fakes. The listener takes a free port here, where production fixes 35001.
const federatedFromTray = (port: number) =>
  Effect.gen(function* () {
    const phases = yield* Queue.unbounded<string>();
    const opened: string[] = [];
    const openedSignal = yield* Deferred.make<void>();
    let windowOpened = 0;
    const browser = Layer.mock(ElectronShell.ElectronShell, {
      openExternal: (url) =>
        Effect.gen(function* () {
          opened.push(String(url));
          yield* Deferred.succeed(openedSignal, undefined);
          return true;
        }),
    });
    const signIn = VpnBrowserSignIn.makeLayer({ port }).pipe(Layer.provide(browser));
    const vpn = makeHarness({
      federated: signIn,
      storedDocument: {
        profiles: [
          storedProfile({
            federated: true,
            needsCredentials: true,
            hostsConfirmedAt: "2026-01-02T00:00:00.000Z",
            profile: Redacted.make(federatedProfile),
          }),
        ],
      },
    });
    const layer = DesktopConnectionsTray.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.mock(DesktopAssets.DesktopAssets, {
            iconPaths: Effect.succeed({
              png: Option.some("fixture.png"),
              ico: Option.none(),
              icns: Option.none(),
            }),
          }),
          Layer.mock(DesktopWindow.DesktopWindow, {
            dispatchMenuAction: () =>
              Effect.sync(() => {
                windowOpened += 1;
              }),
          }),
          Layer.mock(ElectronWindow.ElectronWindow, {
            sendAll: (_channel, value) =>
              Queue.offer(
                phases,
                (value as DesktopVpnState).profiles[0]?.connection.phase ?? "none",
              ),
          }),
          Layer.mock(DesktopClientSettings.DesktopClientSettings, {
            get: Effect.succeedSome({
              ...DEFAULT_CLIENT_SETTINGS,
              localVpnIntegrationEnabled: true,
            }),
          }),
          awsMock(),
          ssmMock(noTunnels),
          vpn.layer,
        ),
      ),
    );
    return { h: vpn, layer, phases, opened, openedSignal, windowOpened: () => windowOpened };
  });

const untilPhase = (phases: Queue.Queue<string>, wanted: string) =>
  Effect.gen(function* () {
    while ((yield* Queue.take(phases)) !== wanted) continue;
  });

const waitingReport = {
  ...idleReport,
  federated: true,
  state: "awaiting_input" as const,
  prompt: { kind: "dynamic_challenge" as const, challenge: IDP_URL, echo: false },
};
const menuLabels = () => native.menu.map((item) => item.label);

it.effect(
  "#443/AC-T2 connects a federated profile that needs credentials from the tray, in the browser",
  () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const { h, layer, phases, opened, openedSignal, windowOpened } =
        yield* federatedFromTray(port);
      yield* Effect.gen(function* () {
        const vpn = yield* DesktopVpn.DesktopVpn;
        const tray = yield* DesktopConnectionsTray.DesktopConnectionsTray;
        const entry = (yield* vpn.getState).profiles[0];
        assert.equal(entry?.federated, true);
        assert.equal(entry?.needsCredentials, true);
        yield* tray.configure;
        const connect = native.menu
          .find((item) => item.label === "atlas: Disconnected")
          ?.submenu?.find((item) => item.label === "Connect…");
        assert.isDefined(connect);
        connect?.click?.();
        yield* untilPhase(phases, "connecting");
        h.control.report = waitingReport;
        yield* vpn.refresh;
        yield* untilPhase(phases, "awaiting-browser");
        yield* Deferred.await(openedSignal);
        assert.equal(windowOpened(), 0);
        assert.deepStrictEqual(opened, [new URL(IDP_URL).href]);
        assert.include(menuLabels(), "VPN: waiting for browser sign-in");
        assert.equal(yield* isFree(port), false);

        const reply = yield* post(port, formFor());
        assert.equal(reply.status, 200);
        yield* untilPhase(phases, "connecting");
        const answer = h.requests.find((request) => request.type === "answer");
        assert.equal(answer?.type === "answer" ? answer.prompt : "", "dynamic_challenge");
        assert.notInclude(menuLabels(), "VPN: waiting for browser sign-in");
        assert.equal(windowOpened(), 0);
        assert.equal(yield* isFree(port), true);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("#443/AC-T2 cancels a federated sign-in from the tray while it waits", () =>
  Effect.gen(function* () {
    const port = yield* freePort;
    const { h, layer, phases, openedSignal } = yield* federatedFromTray(port);
    yield* Effect.gen(function* () {
      const vpn = yield* DesktopVpn.DesktopVpn;
      const tray = yield* DesktopConnectionsTray.DesktopConnectionsTray;
      yield* tray.configure;
      native.menu
        .find((item) => item.label === "atlas: Disconnected")
        ?.submenu?.find((item) => item.label === "Connect…")
        ?.click?.();
      yield* untilPhase(phases, "connecting");
      h.control.report = waitingReport;
      yield* vpn.refresh;
      yield* untilPhase(phases, "awaiting-browser");
      yield* Deferred.await(openedSignal);
      native.menu
        .find((item) => item.label === "atlas: Waiting for sign-in")
        ?.submenu?.find((item) => item.label === "Cancel")
        ?.click?.();
      yield* untilPhase(phases, "disconnecting");
      assert.equal(
        h.requests.some((request) => request.type === "stop"),
        true,
      );
      assert.equal(
        h.requests.some((request) => request.type === "answer"),
        false,
      );
      assert.equal(yield* isFree(port), true);
    }).pipe(Effect.provide(layer));
  }),
);
