import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

export type LoginItemStatus = "not-registered" | "enabled" | "requires-approval" | "not-found";

const KNOWN: ReadonlySet<string> = new Set<LoginItemStatus>([
  "not-registered",
  "enabled",
  "requires-approval",
  "not-found",
]);

export class ElectronLoginItems extends Context.Service<
  ElectronLoginItems,
  {
    /** The status macOS reports for a launchd daemon the app bundles (SMAppService). */
    readonly daemonStatus: (serviceName: string) => Effect.Effect<LoginItemStatus>;
    /** Asks macOS to register the daemon; the person approves it in System Settings. */
    readonly registerDaemon: (serviceName: string) => Effect.Effect<LoginItemStatus>;
  }
>()("@t3tools/desktop/electron/ElectronLoginItems") {}

const readStatus = (serviceName: string): LoginItemStatus => {
  try {
    const { status } = Electron.app.getLoginItemSettings({ type: "daemonService", serviceName });
    return KNOWN.has(status) ? status : "not-found";
  } catch {
    return "not-found";
  }
};

export const make = ElectronLoginItems.of({
  daemonStatus: (serviceName) => Effect.sync(() => readStatus(serviceName)),
  registerDaemon: (serviceName) =>
    Effect.sync(() => {
      try {
        Electron.app.setLoginItemSettings({
          type: "daemonService",
          serviceName,
          openAtLogin: true,
        });
      } catch {
        return "not-found" as const;
      }
      return readStatus(serviceName);
    }),
});

export const layer = Layer.succeed(ElectronLoginItems, make);
