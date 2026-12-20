import { assert, describe, it } from "@effect/vitest";
import type { DesktopSsmAction, DesktopSsmState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the electron module cannot load outside the app; only its window lookups are replaced
vi.mock("electron", () => ({
  webContents: { getFocusedWebContents: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
}));

import * as DesktopSsm from "../../connections/ssm/DesktopSsm.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as Channels from "../channels.ts";
import { controlSsm, getSsmState, installSsmEvents, refreshSsmState } from "./ssm.ts";

const state: DesktopSsmState = {
  status: "idle",
  connections: [],
  problem: null,
  storeUnreadable: false,
};

const ssmLayer = (overrides: Partial<DesktopSsm.DesktopSsm["Service"]> = {}) =>
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the test drives the IPC method alone and the service is exercised in DesktopSsm.test.ts
  Layer.mock(DesktopSsm.DesktopSsm)({
    getState: Effect.succeed(state),
    refresh: Effect.succeed({ ...state, problem: "busy" }),
    control: () => Effect.succeed(state),
    ...overrides,
  });

describe("SSM connection IPC methods", () => {
  it.effect("getSsmState returns the service's current state", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* getSsmState.handler(undefined), state);
    }).pipe(Effect.provide(ssmLayer())),
  );

  it.effect("refreshSsmState returns the state the service refreshed to", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* refreshSsmState.handler(undefined), { ...state, problem: "busy" });
    }).pipe(Effect.provide(ssmLayer())),
  );

  it.effect("controlSsm passes the action to the service and returns its state", () =>
    Effect.gen(function* () {
      const received: DesktopSsmAction[] = [];
      const action: DesktopSsmAction = { action: "start", id: "api" };
      const result = yield* controlSsm.handler(action).pipe(
        Effect.provide(
          ssmLayer({
            control: (value) =>
              Effect.sync(() => {
                received.push(value);
                return { ...state, problem: "not-allowed" };
              }),
          }),
        ),
      );
      assert.deepEqual(received, [action]);
      assert.deepEqual(result, { ...state, problem: "not-allowed" });
    }),
  );
});

describe("installSsmEvents", () => {
  it.effect("forwards a published state to every window on the SSM state channel", () =>
    Effect.gen(function* () {
      const sent: Array<{ channel: string; args: readonly unknown[] }> = [];
      const published: DesktopSsmState = { ...state, problem: "busy" };
      yield* installSsmEvents().pipe(
        Effect.provide(
          Layer.mergeAll(
            ssmLayer({ subscribe: (listener) => listener(published) }),
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- only the broadcast is observed; the real window needs Electron
            Layer.mock(ElectronWindow.ElectronWindow)({
              sendAll: (channel, ...args) =>
                Effect.sync(() => {
                  sent.push({ channel, args });
                }),
            }),
          ),
        ),
      );
      assert.deepEqual(sent, [{ channel: Channels.SSM_STATE_CHANNEL, args: [published] }]);
    }),
  );
});
