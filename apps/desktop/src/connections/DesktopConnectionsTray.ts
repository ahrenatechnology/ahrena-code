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
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopVpn from "./DesktopVpn.ts";
import * as DesktopSsm from "./ssm/DesktopSsm.ts";
import { ssmTrayLines } from "./ssm/SsmTrayLines.ts";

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
  const check = () => {
    void Effect.runPromiseWith(context)(vpn.refresh.pipe(Effect.forkIn(scope), Effect.asVoid));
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
      ? ssmTrayLines(yield* ssm.getState, yield* Clock.currentTimeMillis)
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
            ...(vpnOn
              ? [
                  {
                    label:
                      state.status === "available"
                        ? m(
                            msg`VPNs: ${{ count: state.profiles.filter((profile) => profile.state === "connected").length }} connected at last check`,
                          )
                        : m(msg("VPNs: check in Settings")),
                    enabled: false,
                  },
                  ...state.profiles.slice(0, 20).map((profile) => {
                    const linked =
                      state.bindings
                        ?.filter((binding) => binding.profileName === profile.name)
                        .flatMap(
                          (binding) =>
                            state.environments?.filter(
                              (environment) => environment.environmentId === binding.environmentId,
                            ) ?? [],
                        ) ?? [];
                    const active = state.operation?.phase === "running";
                    const status =
                      state.operation?.profileName === profile.name
                        ? m(msg("Pending"))
                        : profile.state === "connected"
                          ? m(msg("Connected"))
                          : profile.state === "disconnected"
                            ? m(msg("Off"))
                            : m(msg("Connecting or unknown"));
                    return {
                      label: `${profile.name}: ${linked.map((environment) => environment.label).join(", ") || m(msg("No environment"))}`,
                      submenu: [
                        { label: status, enabled: false },
                        {
                          label: m(msg("Connect")),
                          enabled:
                            !active &&
                            !state.operation &&
                            linked.length > 0 &&
                            profile.state === "disconnected",
                          click: act({ profileName: profile.name, action: "connect" }),
                        },
                        {
                          label: m(msg("Disconnect")),
                          enabled:
                            (!active ||
                              (state.operation?.profileName === profile.name &&
                                state.operation.action === "connect")) &&
                            (profile.state !== "disconnected" ||
                              state.operation?.profileName === profile.name),
                          click: act({ profileName: profile.name, action: "disconnect" }),
                        },
                      ],
                    };
                  }),
                  ...(state.problem
                    ? [
                        {
                          label:
                            state.problem === "other-vpn-active"
                              ? m(msg("Disconnect the other VPN first"))
                              : state.problem === "not-confirmed"
                                ? m(msg("State not confirmed. Check again."))
                                : m(msg("VPN action needs attention. Open Environments.")),
                          enabled: false,
                        },
                      ]
                    : []),
                  {
                    label: m(msg("Check VPN status")),
                    enabled: state.operation?.phase !== "running",
                    click: check,
                  },
                  { label: m(msg("Manage VPNs…")), click: navigate("open-environments") },
                ]
              : []),
            ...(tunnels.length > 0 ? [...tunnels, { type: "separator" as const }] : []),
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
