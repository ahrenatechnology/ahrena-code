import { assert, describe, it } from "@effect/vitest";
import type { DesktopVpnAction, DesktopVpnState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Electron is a native module that cannot load under Node; the handlers under test never reach it.
vi.mock("electron", () => ({
  webContents: { getFocusedWebContents: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
  app: { isReady: () => true },
}));

import * as DesktopVpn from "../../connections/DesktopVpn.ts";
import { controlVpn, getVpnState } from "./vpn.ts";

const state: DesktopVpnState = {
  status: "ready",
  helper: "approved",
  profiles: [],
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
};

const SECRET = "x".repeat(2_000);

const vpnLayer = (received: DesktopVpnAction[] = []) =>
  Layer.succeed(
    DesktopVpn.DesktopVpn,
    DesktopVpn.DesktopVpn.of({
      changes: Stream.empty,
      getState: Effect.succeed(state),
      refresh: Effect.succeed(state),
      control: (action) =>
        Effect.sync(() => {
          received.push(action);
          return { ...state, problem: "busy" as const };
        }),
    }),
  );

describe("VPN IPC methods", () => {
  it.effect("getVpnState returns the service's state", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* getVpnState.handler(undefined), state);
    }).pipe(Effect.provide(vpnLayer())),
  );

  it.effect("controlVpn hands a valid action to the service and returns its state", () => {
    const received: DesktopVpnAction[] = [];
    return Effect.gen(function* () {
      const result = yield* controlVpn.handler({ action: "connect", profileId: "atlas" });
      assert.deepEqual(received, [{ action: "connect", profileId: "atlas" }]);
      assert.deepEqual(result, { ...state, problem: "busy" });
    }).pipe(Effect.provide(vpnLayer(received)));
  });

  it.effect("controlVpn refuses an invalid action without echoing any of it", () => {
    const received: DesktopVpnAction[] = [];
    return Effect.gen(function* () {
      const outcome = yield* controlVpn
        .handler({ action: "answer", profileId: "atlas", password: SECRET, remember: false })
        .pipe(Effect.result);
      assert.equal(outcome._tag, "Failure");
      if (outcome._tag === "Failure") {
        assert.equal(String(outcome.failure).includes("xxxx"), false);
        assert.equal(JSON.stringify(outcome.failure).includes("xxxx"), false);
        assert.equal((outcome.failure as Error).message.includes("xxxx"), false);
      }
      assert.deepEqual(received, []);
    }).pipe(Effect.provide(vpnLayer(received)));
  });
});
