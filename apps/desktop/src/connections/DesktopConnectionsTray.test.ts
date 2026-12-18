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
const native = vi.hoisted(() => ({ menu: [] as Item[], destroy: vi.fn() }));
vi.mock("electron", () => ({
  app: { isReady: () => true },
  nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  Menu: { buildFromTemplate: (menu: Item[]) => menu },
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

it.effect(
  "controls the named environment VPN from the system menu and leaves it alone when Labs is disabled",
  () =>
    Effect.gen(function* () {
      native.destroy.mockClear();
      const id = EnvironmentId.make("vpn-test");
      let enabled = DEFAULT_CLIENT_SETTINGS.localVpnIntegrationEnabled;
      let state: DesktopVpnState = {
        status: "available",
        checkedAt: null,
        profiles: [{ name: "Atlas", state: "disconnected" }],
        environments: [{ environmentId: id, label: "Existing workstation" }],
        bindings: [{ environmentId: id, profileName: "Atlas" }],
      };
      const actions: DesktopVpnAction[] = [];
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
                  yield* Deferred.succeed(
                    (value as DesktopVpnState).profiles[0]?.state === "connected"
                      ? connected
                      : disconnected,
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
                  state = {
                    ...state,
                    profiles: [
                      {
                        name: "Atlas",
                        state: action.action === "connect" ? "connected" : "disconnected",
                      },
                    ],
                  };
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
        const menu = native.menu.find(
          (item) => item.label === "Atlas: Existing workstation",
        )?.submenu;
        assert.isDefined(menu);
        const connect = menu?.find((item) => item.label === "Connect");
        assert.isTrue(connect?.enabled);
        connect?.click?.();
        yield* Deferred.await(connected);
        state = {
          ...state,
          operation: { profileName: "Atlas", action: "connect", phase: "running" },
          profiles: [{ name: "Atlas", state: "connecting" }],
        };
        yield* tray.configure;
        const disconnect = native.menu
          .find((item) => item.label === "Atlas: Existing workstation")
          ?.submenu?.find((item) => item.label === "Disconnect");
        assert.isTrue(disconnect?.enabled);
        disconnect?.click?.();
        yield* Deferred.await(disconnected);
        enabled = false;
        yield* tray.configure;
        assert.equal(native.destroy.mock.calls.length, 1);
        assert.deepEqual(actions, [
          { profileName: "Atlas", action: "connect" },
          { profileName: "Atlas", action: "disconnect" },
        ]);
      }).pipe(Effect.provide(layer));
    }),
);
