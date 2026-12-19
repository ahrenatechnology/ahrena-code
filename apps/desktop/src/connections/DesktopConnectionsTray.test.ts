import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  type DesktopVpnAction,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as PubSub from "effect/PubSub";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopVpn from "./DesktopVpn.ts";
import * as DesktopConnectionsTray from "./DesktopConnectionsTray.ts";

type Item = { label?: string; enabled?: boolean; click?: () => void; submenu?: Item[] };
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
          .find((item) => item.label === "Atlas — Disconnected")
          ?.submenu?.find((item) => item.label === "Connect…");
        assert.isDefined(connect);
        connect?.click?.();
        yield* Deferred.await(connected);
        const waiting = native.menu.find((item) => item.label === "Atlas — Waiting for sign-in");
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
