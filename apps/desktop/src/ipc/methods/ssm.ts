import { DesktopSsmAction, DesktopSsmState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopAwsSsm from "../../cloud/DesktopAwsSsm.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
export const getSsmState = DesktopIpc.makeIpcMethod({
  channel: Channels.GET_SSM_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopSsmState,
  handler: Effect.fn("desktop.ipc.ssm.getState")(function* () {
    return yield* (yield* DesktopAwsSsm.DesktopAwsSsm).getState;
  }),
});
export const controlSsm = DesktopIpc.makeIpcMethod({
  channel: Channels.CONTROL_SSM_CHANNEL,
  payload: DesktopSsmAction,
  result: DesktopSsmState,
  handler: Effect.fn("desktop.ipc.ssm.control")(function* (action) {
    return yield* (yield* DesktopAwsSsm.DesktopAwsSsm).control(action);
  }),
});
export const installSsmEvents = Effect.fn("desktop.ipc.ssm.installEvents")(function* () {
  const window = yield* ElectronWindow.ElectronWindow;
  yield* (yield* DesktopAwsSsm.DesktopAwsSsm).subscribe((state) =>
    window.sendAll(Channels.SSM_STATE_CHANNEL, state),
  );
});
