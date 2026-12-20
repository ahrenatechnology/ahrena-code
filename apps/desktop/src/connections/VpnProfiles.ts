import {
  DESKTOP_VPN_MAX_PROFILES,
  type DesktopVpnCredentialMode,
  type DesktopVpnImportReason,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { VpnMemory } from "./VpnMemory.ts";
import type { VpnConfirmations, VpnProfileFiles } from "./VpnProfileDialogs.ts";
import { inspectProfile, profileIdFor, profileNameFromFile } from "./VpnProfileImport.ts";
import type {
  VpnProfileStore,
  VpnStoredDocument,
  VpnStoredProfile,
  VpnStoredSecrets,
} from "./VpnProfileStore.ts";

const EMPTY: VpnStoredDocument = { profiles: [] };

export interface VpnProfilesInput {
  readonly memory: VpnMemory;
  readonly store: VpnProfileStore["Service"];
  readonly files: VpnProfileFiles["Service"];
  readonly confirmations: VpnConfirmations["Service"];
}

/** What the app asks of the stored profiles: imports, removals and credential changes. */
export interface VpnProfiles {
  readonly load: Effect.Effect<VpnStoredDocument | null>;
  readonly find: (id: string) => Effect.Effect<VpnStoredProfile | undefined>;
  /** The profile, or undefined with the problem recorded for the screen. */
  readonly require: (id: string) => Effect.Effect<VpnStoredProfile | undefined>;
  readonly importProfile: () => Effect.Effect<void>;
  readonly remove: (id: string) => Effect.Effect<void>;
  readonly setMode: (id: string, mode: DesktopVpnCredentialMode) => Effect.Effect<void>;
  readonly forget: (id: string) => Effect.Effect<void>;
  readonly remember: (id: string, secrets: Partial<VpnStoredSecrets>) => Effect.Effect<void>;
  readonly confirmHosts: (id: string) => Effect.Effect<void>;
}

// Imports, removals and credential changes. Every write is one encrypted document; a failure to
// read or write it is reported as `storage-unavailable` and never carries the platform's message.
export function makeProfiles({
  memory,
  store,
  files,
  confirmations,
}: VpnProfilesInput): VpnProfiles {
  const load = Effect.gen(function* () {
    if (memory.document !== null) return memory.document;
    const loaded = yield* store.load.pipe(
      Effect.map(Option.getOrElse(() => EMPTY)),
      Effect.tapError((error) =>
        Effect.logWarning("The VPN profiles could not be read.", {
          reason: error.reason,
          platformReason: error.platformReason,
        }),
      ),
      Effect.catchCause(() => Effect.succeed(null)),
    );
    memory.storageFailed = loaded === null;
    memory.document = loaded;
    return loaded;
  });

  const persist = (document: VpnStoredDocument) =>
    memory.storageFailed
      ? Effect.succeed(false)
      : store.save(document).pipe(
          Effect.tap(() => Effect.sync(() => (memory.document = document))),
          Effect.as(true),
          Effect.tapError((error) =>
            Effect.logWarning("The VPN profiles could not be saved.", {
              reason: error.reason,
              platformReason: error.platformReason,
            }),
          ),
          Effect.catchCause(() => Effect.succeed(false)),
        );

  const find = (id: string) =>
    load.pipe(Effect.map((document) => document?.profiles.find((profile) => profile.id === id)));

  /** The profile, or undefined with the problem recorded for the screen. */
  const require = Effect.fn("VpnProfiles.require")(function* (id: string) {
    const document = yield* load;
    const profile = document?.profiles.find((candidate) => candidate.id === id);
    if (document === null) memory.problem = "storage-unavailable";
    else if (profile === undefined) memory.problem = "unknown-profile";
    return profile;
  });

  const refuse = (fileName: string, reason: DesktopVpnImportReason, subject: string | null) =>
    Effect.sync(() => {
      memory.importRefusal = { fileName: fileName.slice(0, 256), reason, subject };
    });

  // The person chooses the file here, in the main process: no file name or text arrives from the renderer.
  const importProfile = Effect.fn("VpnProfiles.import")(function* () {
    memory.importRefusal = null;
    const picked = yield* files.pick;
    if (Option.isNone(picked)) return;
    const file = picked.value;
    if (file._tag === "TooLarge") return yield* refuse(file.fileName, "too-large", null);
    if (file._tag === "Unreadable") return yield* refuse(file.fileName, "not-a-profile", null);
    const { fileName, content } = file;
    const inspection = inspectProfile(content);
    if (inspection._tag === "Refused")
      return yield* refuse(fileName, inspection.reason, inspection.subject);
    const name = profileNameFromFile(fileName);
    if (name === null) return yield* refuse(fileName, "not-a-profile", null);
    const document = yield* load;
    if (document === null) return yield* refuse(fileName, "storage-unavailable", null);
    if (document.profiles.length >= DESKTOP_VPN_MAX_PROFILES)
      return yield* refuse(fileName, "too-many-profiles", null);
    if (document.profiles.some((profile) => profile.name === name))
      return yield* refuse(fileName, "duplicate", name);
    const accepted = yield* confirmations.importProfile({ name, hosts: inspection.remotes });
    if (!accepted) return;
    const importedAt = DateTime.formatIso(yield* DateTime.now);
    const taken = new Set(document.profiles.map((profile) => profile.id));
    const added: VpnStoredProfile = {
      id: profileIdFor(name, taken),
      name,
      fileName: fileName.slice(0, 256),
      importedAt,
      federated: inspection.federated,
      needsCredentials: inspection.needsCredentials,
      hostsConfirmedAt: null,
      credentials: "ask",
      profile: Redacted.make(content),
      secrets: null,
    };
    const saved = yield* persist({ profiles: [...document.profiles, added] });
    if (!saved) yield* refuse(fileName, "storage-unavailable", null);
  });

  const update = Effect.fn("VpnProfiles.update")(function* (
    id: string,
    change: (profile: VpnStoredProfile) => VpnStoredProfile,
  ) {
    const profile = yield* require(id);
    const document = yield* load;
    if (profile === undefined || document === null) return;
    const saved = yield* persist({
      profiles: document.profiles.map((candidate) =>
        candidate.id === id ? change(candidate) : candidate,
      ),
    });
    if (!saved) memory.problem = "storage-unavailable";
  });

  const remove = Effect.fn("VpnProfiles.remove")(function* (id: string) {
    const profile = yield* require(id);
    const document = yield* load;
    if (profile === undefined || document === null) return;
    const saved = yield* persist({
      profiles: document.profiles.filter((candidate) => candidate.id !== id),
    });
    if (saved) memory.connections.delete(id);
    else memory.problem = "storage-unavailable";
  });

  const setMode = (id: string, mode: DesktopVpnCredentialMode) =>
    update(id, (profile) => ({
      ...profile,
      credentials: mode,
      secrets: mode === "ask" ? null : profile.secrets,
    }));

  const confirmHosts = Effect.fn("VpnProfiles.confirmHosts")(function* (id: string) {
    const confirmedAt = DateTime.formatIso(yield* DateTime.now);
    yield* update(id, (profile) => ({ ...profile, hostsConfirmedAt: confirmedAt }));
  });

  const forget = (id: string) => update(id, (profile) => ({ ...profile, secrets: null }));

  const remember = (id: string, secrets: Partial<VpnStoredSecrets>) =>
    update(id, (profile) => {
      const username = secrets.username ?? profile.secrets?.username;
      const password = secrets.password ?? profile.secrets?.password;
      if (username === undefined || password === undefined) return profile;
      return {
        ...profile,
        credentials: "stored",
        secrets: {
          username,
          password,
        },
      };
    });

  return { load, find, require, importProfile, remove, setMode, forget, remember, confirmHosts };
}
