import {
  DesktopSsmAction,
  DesktopSsmMachineSearch,
  DesktopSsmMachineSearchRequest,
  DesktopSsmSshConfigImport,
  DesktopSsmSshConfigRequest,
  DesktopSsmState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopSsm from "../../connections/ssm/DesktopSsm.ts";
import { searchMachines } from "../../connections/ssm/SsmMachineSearch.ts";
import { importSshConfig } from "../../connections/ssm/SsmSshConfigImport.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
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
export const importSsmSshConfig = DesktopIpc.makeIpcMethod({
  channel: Channels.IMPORT_SSM_SSH_CONFIG_CHANNEL,
  payload: DesktopSsmSshConfigRequest,
  result: DesktopSsmSshConfigImport,
  handler: Effect.fn("desktop.ipc.ssm.importSshConfig")(function* (request) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const settings = yield* DesktopClientSettings.DesktopClientSettings;
    const enabled = yield* settings.get.pipe(
      Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
      Effect.orElseSucceed(() => false),
    );
    return yield* importSshConfig(environment, enabled, request);
  }),
});
export const searchSsmMachines = DesktopIpc.makeIpcMethod({
  channel: Channels.SEARCH_SSM_MACHINES_CHANNEL,
  payload: DesktopSsmMachineSearchRequest,
  result: DesktopSsmMachineSearch,
  handler: Effect.fn("desktop.ipc.ssm.searchMachines")(function* (request) {
    const settings = yield* DesktopClientSettings.DesktopClientSettings;
    const enabled = yield* settings.get.pipe(
      Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
      Effect.orElseSucceed(() => false),
    );
    return yield* searchMachines(enabled, request);
  }),
});
export const installSsmEvents = Effect.fn("desktop.ipc.ssm.installEvents")(function* () {
  const window = yield* ElectronWindow.ElectronWindow;
  yield* (yield* DesktopSsm.DesktopSsm).subscribe((state) =>
    window.sendAll(Channels.SSM_STATE_CHANNEL, state),
  );
});
