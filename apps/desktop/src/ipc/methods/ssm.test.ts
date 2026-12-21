import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsState,
  type DesktopSsmAction,
  type DesktopSsmState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { TestClock } from "effect/testing";
import { vi } from "vite-plus/test";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the electron module cannot load outside the app; only its window lookups are replaced
vi.mock("electron", () => ({
  webContents: { getFocusedWebContents: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
}));

import { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import { DesktopAwsCredentials } from "../../cloud/DesktopAwsCredentials.ts";
import * as DesktopSsm from "../../connections/ssm/DesktopSsm.ts";
import { SsmMachineLister } from "../../connections/ssm/SsmMachineSearch.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as Channels from "../channels.ts";
import {
  controlSsm,
  getSsmState,
  installSsmEvents,
  refreshSsmState,
  searchSsmMachines,
} from "./ssm.ts";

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

describe("searchSsmMachines", () => {
  const aws: DesktopAwsState = {
    status: "idle",
    sessions: [
      {
        id: "acme",
        setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
        status: "valid",
        expiresAt: "2099-01-01T00:00:00.000Z",
        profiles: [],
        activeProfile: { accountId: "111111111111", roleName: "Admin" },
        problem: null,
      },
    ],
    importable: [],
    flow: null,
    problem: null,
  };
  const found = { machines: [{ id: "i-0123456789abcdef0", name: "api", platform: "Linux" }] };
  const layerWith = (labsOn: boolean, listed: unknown[]) =>
    Layer.mergeAll(
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the method reads the Labs flag alone
      Layer.mock(DesktopClientSettings.DesktopClientSettings)({
        get: Effect.succeedSome({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: labsOn }),
      }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the session is read, never signed in
      Layer.mock(DesktopAwsCloud)({ getState: Effect.succeed(aws) }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- only the environment of a profile is read
      Layer.mock(DesktopAwsCredentials)({ environment: () => Effect.succeed({}) }),
      Layer.succeed(SsmMachineLister, {
        list: (call) => {
          listed.push(call.region);
          return Effect.succeed({ ...found, truncated: false });
        },
      }),
    );

  it.effect("lists the machines of the session and region it is asked for", () => {
    const listed: unknown[] = [];
    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-01-01T12:00:00.000Z"));
      const result = yield* searchSsmMachines.handler({ sessionId: "acme", region: "us-east-2" });
      assert.deepEqual(result, { status: "ok", ...found, truncated: false });
      assert.deepEqual(listed, ["us-east-2"]);
    }).pipe(Effect.provide(layerWith(true, listed)));
  });

  it.effect("answers disabled, and asks AWS nothing, while Labs is off", () => {
    const listed: unknown[] = [];
    return Effect.gen(function* () {
      const result = yield* searchSsmMachines.handler({ sessionId: "acme", region: "us-east-2" });
      assert.deepEqual(result, { status: "disabled" });
      assert.deepEqual(listed, []);
    }).pipe(Effect.provide(layerWith(false, listed)));
  });

  it("is a channel of its own, which the request and the answer are checked on", () => {
    assert.equal(searchSsmMachines.channel, Channels.SEARCH_SSM_MACHINES_CHANNEL);
  });
});
