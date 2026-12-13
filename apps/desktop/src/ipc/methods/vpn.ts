import { DesktopVpnState, DesktopVpnAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopVpn from "../../connections/DesktopVpn.ts";
import * as DesktopConnectionsTray from "../../connections/DesktopConnectionsTray.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";

export const getVpnState = DesktopIpc.makeIpcMethod({
  channel: Channels.GET_VPN_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopVpnState,
  handler: Effect.fn("desktop.ipc.vpn.getState")(function* () {
    return yield* (yield* DesktopVpn.DesktopVpn).getState;
  }),
});

export const refreshVpnState = DesktopIpc.makeIpcMethod({
  channel: Channels.REFRESH_VPN_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopVpnState,
  handler: Effect.fn("desktop.ipc.vpn.refresh")(function* () {
    const state = yield* (yield* DesktopVpn.DesktopVpn).refresh;
    yield* (yield* DesktopConnectionsTray.DesktopConnectionsTray).configure;
    return state;
  }),
});

export const openVpnClient = DesktopIpc.makeIpcMethod({
  channel: Channels.OPEN_VPN_CLIENT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.vpn.openClient")(function* () {
    yield* (yield* DesktopVpn.DesktopVpn).openClient;
  }),
});

export const controlVpn = DesktopIpc.makeIpcMethod({
  channel: Channels.CONTROL_VPN_CHANNEL,
  payload: DesktopVpnAction,
  result: DesktopVpnState,
  handler: Effect.fn("desktop.ipc.vpn.control")(function* (action) {
    return yield* (yield* DesktopVpn.DesktopVpn).control(action);
  }),
});
