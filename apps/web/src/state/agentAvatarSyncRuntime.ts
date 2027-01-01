import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { autoIconRequests } from "../components/settings/autoIconRequests";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { type AvatarSyncPorts, startAgentAvatarSync } from "./agentAvatarSync";
import { serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope, readPreparedConnection } from "./session";

/**
 * Connected environments with their settings and sync capability. It changes on connect, on a config
 * push and on any settings push, which includes the stamp a local avatar write moves.
 */
const avatarSyncEnvironmentsAtom = Atom.make((get) =>
  [...get(environmentCatalog.catalogValueAtom).entries.keys()].flatMap((environmentId) => {
    const connected = Option.match(
      AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
      { onNone: () => false, onSome: (connection) => connection.phase === "connected" },
    );
    // The session carries the connection's scopes, read below.
    get(environmentSession.sessionStateAtom(environmentId));
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    // Only servers that advertise the sync stamp their writes; the others are left alone.
    const agentAvatarSyncVersion = get(
      serverEnvironment.configValueAtom(environmentId),
    )?.agentAvatarSyncVersion;
    return connected && settings !== null
      ? [{ environmentId, agentAvatarSyncVersion, settings }]
      : [];
  }),
).pipe(Atom.withLabel("web-agent-avatar-sync-environments"));

const connectionOf = (environmentId: EnvironmentId) => {
  const prepared = readPreparedConnection(environmentId);
  if (prepared === null) throw new Error("The environment has no connection.");
  return prepared;
};

const ports: AvatarSyncPorts = {
  image: (id, slot) =>
    slot === "auto"
      ? autoIconRequests.image(connectionOf(id))
      : autoIconRequests.agentImage(connectionOf(id), slot),
  upload: (id, slot, bytes) =>
    slot === "auto"
      ? autoIconRequests.upload(connectionOf(id), bytes)
      : autoIconRequests.agentUpload(connectionOf(id), slot, bytes),
  accept: (id, slot, previewId) =>
    slot === "auto"
      ? autoIconRequests.accept(connectionOf(id), previewId)
      : autoIconRequests.agentAccept(connectionOf(id), slot, previewId),
  remove: (id, slot) =>
    slot === "auto"
      ? autoIconRequests.remove(connectionOf(id))
      : autoIconRequests.agentRemove(connectionOf(id), slot),
  updateSettings: async (environmentId, patch) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch } },
      { reportFailure: false },
    );
    if (result._tag !== "Success") throw new Error("The settings write failed.");
  },
};

/** Keeps the avatar style and Custom images the same on every environment this client reaches. */
export function startAppAgentAvatarSync() {
  return startAgentAvatarSync({
    readEnvironments: () =>
      appAtomRegistry
        .get(avatarSyncEnvironmentsAtom)
        .filter(
          ({ environmentId }) =>
            readPreparedConnection(environmentId) !== null &&
            readEnvironmentScope(environmentId, AuthSettingsWriteScope),
        ),
    subscribe: (listener) => appAtomRegistry.subscribe(avatarSyncEnvironmentsAtom, listener),
    ports,
  });
}
