import type { DesktopVpnAction } from "@t3tools/contracts";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as Channels from "../ipc/channels.ts";
import * as Schema from "effect/Schema";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Electron from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopAwsCloud from "../cloud/DesktopAwsCloud.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopVpn from "./DesktopVpn.ts";
import * as DesktopSsm from "./ssm/DesktopSsm.ts";
import { ssmTrayLines } from "./ssm/SsmTrayLines.ts";
import { vpnTrayItems } from "./VpnTrayMenu.ts";

class ConnectionsTrayError extends Schema.TaggedError<ConnectionsTrayError>()(
  "ConnectionsTrayError",
  { cause: Schema.Defect() },
) {}

export class DesktopConnectionsTray extends Context.Service<
  DesktopConnectionsTray,
  {
    readonly configure: Effect.Effect<void>;
  }
>()("@t3tools/desktop/connections/DesktopConnectionsTray") {}

const make = Effect.gen(function* () {
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const assets = yield* DesktopAssets.DesktopAssets;
  const window = yield* DesktopWindow.DesktopWindow;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const vpn = yield* DesktopVpn.DesktopVpn;
  const ssm = yield* DesktopSsm.DesktopSsm;
  const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
  let tray: Electron.Tray | null = null;
  const destroy = () => {
    tray?.destroy();
    tray = null;
  };
  yield* Effect.addFinalizer(() => Effect.sync(destroy));
  const scope = yield* Scope.Scope;
  const context = yield* Effect.context<never>();
  const navigate = (action: string) => () => {
    void Effect.runPromiseWith(context)(
      window.dispatchMenuAction(action, { reveal: true }).pipe(
        Effect.catch(() =>
          Effect.logWarning("Could not open a window from the connections tray.", {
            operation: "tray-navigate",
            action,
          }),
        ),
      ),
    );
  };
  const act = (action: DesktopVpnAction) => () => {
    void Effect.runPromiseWith(context)(
      vpn.control(action).pipe(Effect.forkIn(scope), Effect.asVoid),
    );
  };
  const configure = Effect.gen(function* () {
    const value = yield* settings.get.pipe(Effect.orElseSucceed(() => Option.none()));
    const vpnOn = Option.isSome(value) && value.value.localVpnIntegrationEnabled;
    const cloudOn = Option.isSome(value) && value.value.cloudConnectionsEnabled;
    if (!vpnOn && !cloudOn) {
      destroy();
      return;
    }
    if (!Electron.app.isReady()) return;
    const state = yield* vpn.getState;
    const tunnels = cloudOn
      ? ssmTrayLines(
          yield* ssm.getState,
          yield* Clock.currentTimeMillis,
          (yield* cloud.getState).sessions,
        )
      : [];
    const icons = yield* assets.iconPaths;
    if (Option.isNone(icons.png)) return;
    const iconPath = icons.png.value;
    yield* Effect.try({
      try: () => {
        if (tray === null) {
          tray = new Electron.Tray(
            Electron.nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 }),
          );
          tray.setToolTip("Ahrena Code");
        }
        tray.setContextMenu(
          Electron.Menu.buildFromTemplate([
            { label: m(msg("Environments")), click: navigate("open-environments") },
            { label: m(msg("Sharing & access")), click: navigate("open-sharing-access") },
            { type: "separator" },
            ...(vpnOn && state.status === "ready"
              ? vpnTrayItems(state, { act, openConnections: navigate("open-environments") })
              : []),
            ...(tunnels.length > 0 ? [{ type: "separator" as const }, ...tunnels] : []),
            { type: "separator" },
            { role: "quit", label: m(msg("Quit Ahrena Code")) },
          ]),
        );
      },
      catch: (cause) => new ConnectionsTrayError({ cause }),
    }).pipe(
      Effect.catch(() =>
        Effect.logWarning("Could not update connections tray.", { operation: "build-tray-menu" }),
      ),
    );
  });
  yield* ssm.subscribe(() => configure);
  yield* vpn.changes.pipe(
    Stream.runForEach(() =>
      Effect.gen(function* () {
        yield* configure;
        yield* electronWindow.sendAll(Channels.VPN_STATE_CHANNEL, yield* vpn.getState);
      }),
    ),
    Effect.forkScoped,
  );
  return DesktopConnectionsTray.of({ configure });
});

export const layer = Layer.effect(DesktopConnectionsTray, make);
