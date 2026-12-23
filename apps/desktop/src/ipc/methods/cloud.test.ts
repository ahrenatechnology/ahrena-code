import { assert, describe, it } from "@effect/vitest";
import type { DesktopAwsAction, DesktopAwsState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({
  webContents: { getFocusedWebContents: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
}));

import * as DesktopAwsCloud from "../../cloud/DesktopAwsCloud.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as Channels from "../channels.ts";
import { controlAws, getAwsState, installCloudEvents, refreshAwsState } from "./cloud.ts";

const state: DesktopAwsState = {
  status: "idle",
  sessions: [
    {
      id: "corp",
      setup: { startUrl: "https://corp.awsapps.com/start", region: "eu-west-1" },
      status: "signed-out",
      expiresAt: null,
      profiles: [],
      activeProfile: null,
      problem: null,
    },
  ],
  outOfScope: [],
  flow: null,
  problem: null,
};

const cloudLayer = (overrides: Partial<DesktopAwsCloud.DesktopAwsCloud["Service"]> = {}) =>
  Layer.mock(DesktopAwsCloud.DesktopAwsCloud)({
    getState: Effect.succeed(state),
    refresh: Effect.succeed({ ...state, problem: "busy" }),
    control: () => Effect.succeed({ ...state, status: "signing-in" }),
    ...overrides,
  });

describe("AWS cloud IPC methods", () => {
  it.effect("getAwsState returns the service's current state", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* getAwsState.handler(undefined), state);
    }).pipe(Effect.provide(cloudLayer())),
  );

  it.effect("refreshAwsState returns the state the service refreshed to", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* refreshAwsState.handler(undefined), {
        ...state,
        problem: "busy",
      });
    }).pipe(Effect.provide(cloudLayer())),
  );

  it.effect("controlAws passes the action to the service and returns its state", () =>
    Effect.gen(function* () {
      const received: DesktopAwsAction[] = [];
      const action: DesktopAwsAction = { action: "sign-in", sessionId: "corp" };
      const result = yield* controlAws.handler(action).pipe(
        Effect.provide(
          cloudLayer({
            control: (value) =>
              Effect.sync(() => {
                received.push(value);
                return { ...state, status: "signing-in" };
              }),
          }),
        ),
      );
      assert.deepEqual(received, [action]);
      assert.deepEqual(result, { ...state, status: "signing-in" });
    }),
  );
});

describe("installCloudEvents", () => {
  it.effect("forwards a published state to every window on the AWS state channel", () =>
    Effect.gen(function* () {
      const sent: Array<{ channel: string; args: readonly unknown[] }> = [];
      const published: DesktopAwsState = { ...state, status: "signing-in" };
      yield* installCloudEvents().pipe(
        Effect.provide(
          Layer.mergeAll(
            cloudLayer({ subscribe: (listener) => listener(published) }),
            Layer.mock(ElectronWindow.ElectronWindow)({
              sendAll: (channel, ...args) =>
                Effect.sync(() => {
                  sent.push({ channel, args });
                }),
            }),
          ),
        ),
      );
      assert.deepEqual(sent, [{ channel: Channels.AWS_STATE_CHANNEL, args: [published] }]);
    }),
  );
});
