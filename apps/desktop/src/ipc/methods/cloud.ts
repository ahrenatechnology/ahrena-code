import { DesktopAwsAction, DesktopAwsState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopAwsCloud from "../../cloud/DesktopAwsCloud.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";

export const getAwsState = DesktopIpc.makeIpcMethod({
  channel: Channels.GET_AWS_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopAwsState,
  handler: Effect.fn("desktop.ipc.cloud.getState")(function* () {
    return yield* (yield* DesktopAwsCloud.DesktopAwsCloud).getState;
  }),
});
export const refreshAwsState = DesktopIpc.makeIpcMethod({
  channel: Channels.REFRESH_AWS_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopAwsState,
  handler: Effect.fn("desktop.ipc.cloud.refresh")(function* () {
    return yield* (yield* DesktopAwsCloud.DesktopAwsCloud).refresh;
  }),
});
export const controlAws = DesktopIpc.makeIpcMethod({
  channel: Channels.CONTROL_AWS_CHANNEL,
  payload: DesktopAwsAction,
  result: DesktopAwsState,
  handler: Effect.fn("desktop.ipc.cloud.control")(function* (action) {
    return yield* (yield* DesktopAwsCloud.DesktopAwsCloud).control(action);
  }),
});
export const installCloudEvents = Effect.fn("desktop.ipc.cloud.installEvents")(function* () {
  const window = yield* ElectronWindow.ElectronWindow;
  yield* (yield* DesktopAwsCloud.DesktopAwsCloud).subscribe((state) =>
    window.sendAll(Channels.AWS_STATE_CHANNEL, state),
  );
});
