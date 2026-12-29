import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { beforeEach, vi } from "vite-plus/test";

const { getLoginItemSettingsMock, setLoginItemSettingsMock } = vi.hoisted(() => ({
  getLoginItemSettingsMock: vi.fn(),
  setLoginItemSettingsMock: vi.fn(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Electron is a native module that cannot load under Node; the test only checks the login-item calls the adapter makes.
vi.mock("electron", () => ({
  app: {
    getLoginItemSettings: getLoginItemSettingsMock,
    setLoginItemSettings: setLoginItemSettingsMock,
  },
}));

import * as ElectronLoginItems from "./ElectronLoginItems.ts";

const SERVICE = "technology.ahrena.code.vpn-helper.plist";

describe("ElectronLoginItems", () => {
  beforeEach(() => {
    getLoginItemSettingsMock.mockReset();
    setLoginItemSettingsMock.mockReset();
  });

  it.effect("reads the status of a daemon service", () =>
    Effect.gen(function* () {
      getLoginItemSettingsMock.mockReturnValue({ status: "requires-approval" });
      const items = yield* ElectronLoginItems.ElectronLoginItems;
      assert.equal(yield* items.daemonStatus(SERVICE), "requires-approval");
      assert.deepEqual(getLoginItemSettingsMock.mock.calls, [
        [{ type: "daemonService", serviceName: SERVICE }],
      ]);
    }).pipe(Effect.provide(ElectronLoginItems.layer)),
  );

  it.effect("registers the daemon and returns the status afterwards", () =>
    Effect.gen(function* () {
      getLoginItemSettingsMock.mockReturnValue({ status: "enabled" });
      const items = yield* ElectronLoginItems.ElectronLoginItems;
      assert.equal(yield* items.registerDaemon(SERVICE), "enabled");
      assert.deepEqual(setLoginItemSettingsMock.mock.calls, [
        [{ type: "daemonService", serviceName: SERVICE, openAtLogin: true }],
      ]);
    }).pipe(Effect.provide(ElectronLoginItems.layer)),
  );

  it.effect("unregisters the daemon, and a refusal from macOS does not fail the call", () =>
    Effect.gen(function* () {
      const items = yield* ElectronLoginItems.ElectronLoginItems;
      yield* items.unregisterDaemon(SERVICE);
      setLoginItemSettingsMock.mockImplementation(() => {
        throw new Error("refused");
      });
      yield* items.unregisterDaemon(SERVICE);
      assert.deepEqual(setLoginItemSettingsMock.mock.calls, [
        [{ type: "daemonService", serviceName: SERVICE, openAtLogin: false }],
        [{ type: "daemonService", serviceName: SERVICE, openAtLogin: false }],
      ]);
    }).pipe(Effect.provide(ElectronLoginItems.layer)),
  );

  it.effect("reports not-found when Electron throws or sends a status it does not know", () =>
    Effect.gen(function* () {
      const items = yield* ElectronLoginItems.ElectronLoginItems;
      getLoginItemSettingsMock.mockImplementation(() => {
        throw new Error("unsupported");
      });
      assert.equal(yield* items.daemonStatus(SERVICE), "not-found");
      getLoginItemSettingsMock.mockReturnValue({ status: "something-new" });
      assert.equal(yield* items.daemonStatus(SERVICE), "not-found");
    }).pipe(Effect.provide(ElectronLoginItems.layer)),
  );

  it.each([
    ["/Applications/Ahrena Code.app/Contents/MacOS/Ahrena Code", true],
    ["/Users/x/Applications/Ahrena Code.app/Contents/MacOS/Ahrena Code", false],
    ["/Users/x/repo/release/mac-arm64/Ahrena Code.app/Contents/MacOS/Ahrena Code", false],
    ["/Applications/Tools/Ahrena Code.app/Contents/MacOS/Ahrena Code", false],
    ["/Users/x/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron", false],
  ])("#1003/AC-2 takes %j as the installed app: %s", (execPath, installed) => {
    assert.equal(ElectronLoginItems.isInstalledExecutable(execPath), installed);
  });
});
