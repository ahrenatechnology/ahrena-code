import { DesktopSsmAction, DesktopSsmState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopSsm from "../../connections/ssm/DesktopSsm.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";

export const getSsmState = DesktopIpc.makeIpcMethod({
  channel: Channels.GET_SSM_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopSsmState,
  handler: Effect.fn("desktop.ipc.ssm.getState")(function* () {
    return yield* (yield* DesktopSsm.DesktopSsm).getState;
  }),
});
export const refreshSsmState = DesktopIpc.makeIpcMethod({
  channel: Channels.REFRESH_SSM_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopSsmState,
  handler: Effect.fn("desktop.ipc.ssm.refresh")(function* () {
    return yield* (yield* DesktopSsm.DesktopSsm).refresh;
  }),
});
export const controlSsm = DesktopIpc.makeIpcMethod({
  channel: Channels.CONTROL_SSM_CHANNEL,
  payload: DesktopSsmAction,
  result: DesktopSsmState,
  handler: Effect.fn("desktop.ipc.ssm.control")(function* (action) {
    return yield* (yield* DesktopSsm.DesktopSsm).control(action);
  }),
});
export const installSsmEvents = Effect.fn("desktop.ipc.ssm.installEvents")(function* () {
  const window = yield* ElectronWindow.ElectronWindow;
  yield* (yield* DesktopSsm.DesktopSsm).subscribe((state) =>
    window.sendAll(Channels.SSM_STATE_CHANNEL, state),
  );
});
