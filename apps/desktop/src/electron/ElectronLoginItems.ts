import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
    /** Asks macOS to unregister the daemon, whichever copy of the app registered it. */
    readonly unregisterDaemon: (serviceName: string) => Effect.Effect<void>;
    /** Whether this process runs from a bundle directly in /Applications, the installed app. */
    readonly runsFromApplications: Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/electron/ElectronLoginItems") {}

/** True for the executable of a bundle that sits directly in /Applications, not ~/Applications or a build folder. */
export const isInstalledExecutable = (execPath: string): boolean =>
  /^\/Applications\/[^/]+\.app\/Contents\/MacOS\/[^/]+$/.test(execPath);

// A failing macOS call reads as "not-found"; the failure is logged with the service name only.
const readStatus = (serviceName: string): Effect.Effect<LoginItemStatus> =>
  Effect.try({
    try: (): LoginItemStatus => {
      const { status } = Electron.app.getLoginItemSettings({ type: "daemonService", serviceName });
      return KNOWN.has(status) ? status : "not-found";
    },
    catch: () => "not-found" as const,
  }).pipe(
    Effect.tapError(() =>
      Effect.logWarning("Could not read the VPN helper's login item status.", { serviceName }),
    ),
    Effect.orElseSucceed((): LoginItemStatus => "not-found"),
  );

/** @public */
export const make = ElectronLoginItems.of({
  daemonStatus: Effect.fn("ElectronLoginItems.daemonStatus")(function* (serviceName) {
    return yield* readStatus(serviceName);
  }),
  registerDaemon: Effect.fn("ElectronLoginItems.registerDaemon")(function* (serviceName) {
    const registered = yield* Effect.try({
      try: () =>
        Electron.app.setLoginItemSettings({
          type: "daemonService",
          serviceName,
          openAtLogin: true,
        }),
      catch: () => "not-found" as const,
    }).pipe(
      Effect.tapError(() =>
        Effect.logWarning("Could not register the VPN helper's login item.", { serviceName }),
      ),
      Effect.option,
    );
    return Option.isNone(registered) ? ("not-found" as const) : yield* readStatus(serviceName);
  }),
  unregisterDaemon: Effect.fn("ElectronLoginItems.unregisterDaemon")(function* (serviceName) {
    yield* Effect.try({
      try: () =>
        Electron.app.setLoginItemSettings({
          type: "daemonService",
          serviceName,
          openAtLogin: false,
        }),
      catch: () => "not-found" as const,
    }).pipe(
      Effect.tapError(() =>
        Effect.logWarning("Could not unregister the VPN helper's login item.", { serviceName }),
      ),
      Effect.ignore,
    );
  }),
  runsFromApplications: Effect.sync(() => {
    try {
      return Electron.app.isInApplicationsFolder() && isInstalledExecutable(process.execPath);
    } catch {
      return false;
    }
  }),
});

export const layer = Layer.succeed(ElectronLoginItems, make);
