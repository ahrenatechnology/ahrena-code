import * as Schema from "effect/Schema";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Electron from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopVpn from "./DesktopVpn.ts";

class ConnectionsTrayError extends Schema.TaggedError<ConnectionsTrayError>()(
  "ConnectionsTrayError",
  {},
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
  const vpn = yield* DesktopVpn.DesktopVpn;
  let tray: Electron.Tray | null = null;
  const destroy = () => {
    tray?.destroy();
    tray = null;
  };
  yield* Effect.addFinalizer(() => Effect.sync(destroy));
  const context = yield* Effect.context<never>();
  const navigate = (action: string) => () => {
    void Effect.runPromiseWith(context)(
      window.dispatchMenuAction(action, { reveal: true }).pipe(Effect.ignore),
    );
  };
  return DesktopConnectionsTray.of({
    configure: Effect.gen(function* () {
      const value = yield* settings.get.pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(value) || !value.value.localVpnIntegrationEnabled) {
        destroy();
        return;
      }
      if (!Electron.app.isReady()) return;
      const state = yield* vpn.getState;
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
              {
                label:
                  state.status === "available"
                    ? m(
                        msg`VPNs: ${{ count: state.profiles.filter((profile) => profile.state === "connected").length }} connected at last check`,
                      )
                    : m(msg("VPNs: check in Settings")),
                enabled: false,
              },
              { label: m(msg("Manage VPNs…")), click: navigate("open-environments") },
              { type: "separator" },
              { role: "quit", label: m(msg("Quit Ahrena Code")) },
            ]),
          );
        },
        catch: () => new ConnectionsTrayError({}),
      }).pipe(Effect.catch(() => Effect.logWarning("Could not update connections tray.")));
    }),
  });
});

export const layer = Layer.effect(DesktopConnectionsTray, make);
