import {
  DESKTOP_VPN_MAX_PROFILES,
  type DesktopVpnCredentialMode,
  DesktopVpnProfileName,
  type DesktopVpnImportReason,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { AwsVpnClientCandidate, AwsVpnClientProfiles } from "./AwsVpnClientProfiles.ts";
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
const DETECTION_TIMEOUT = "5 seconds";

const isProfileName = Schema.is(DesktopVpnProfileName);
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

type DetectionVerdict =
  | { readonly _tag: "Accepted"; readonly inspection: AcceptedInspection }
  | {
      readonly _tag: "Refused";
      readonly reason: DesktopVpnImportReason;
      readonly subject: string | null;
    };

type AcceptedInspection = Extract<ReturnType<typeof inspectProfile>, { readonly _tag: "Accepted" }>;

/** The import's own checks, applied to what AWS VPN Client holds. */
const judgeDetected = (candidate: AwsVpnClientCandidate): DetectionVerdict => {
  if (!isProfileName(candidate.name) || CONTROL_CHARACTER.test(candidate.name)) {
    return { _tag: "Refused", reason: "not-a-profile", subject: null };
  }
  if (candidate._tag === "TooLarge") return { _tag: "Refused", reason: "too-large", subject: null };
  if (candidate._tag === "Unreadable") {
    return { _tag: "Refused", reason: "not-a-profile", subject: null };
  }
  const inspection = inspectProfile(Redacted.value(candidate.content));
  return inspection._tag === "Refused"
    ? { _tag: "Refused", reason: inspection.reason, subject: inspection.subject }
    : { _tag: "Accepted", inspection };
};

export interface VpnProfilesInput {
  readonly memory: VpnMemory;
  readonly store: VpnProfileStore["Service"];
  readonly files: VpnProfileFiles["Service"];
  readonly confirmations: VpnConfirmations["Service"];
  readonly detector: AwsVpnClientProfiles["Service"];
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
  /** Records which profile's engine the helper may run; `null` once none can be. */
  readonly markActive: (id: string | null) => Effect.Effect<void>;
}

// Imports, removals and credential changes. Every write is one encrypted document; a failure to
// read or write it is reported as `storage-unavailable` and never carries the platform's message.
export function makeProfiles({
  memory,
  store,
  files,
  confirmations,
  detector,
}: VpnProfilesInput): VpnProfiles {
  // The document is published only after detection, and a second caller waits here for it, so
  // detection's save never overwrites an action's write. Never held by an action: no deadlock.
  const loading = Semaphore.makeUnsafe(1);

  const loadFirst = Effect.gen(function* () {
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
    if (loaded === null) return null;
    // Once per app run, and only over a store that can be written back.
    yield* detect(loaded);
    // Detection saves its additions, which publishes them; with none, the document read stands.
    memory.document ??= loaded;
    return memory.document;
  });

  const load = Effect.suspend(() =>
    memory.document !== null ? Effect.succeed(memory.document) : loading.withPermits(1)(loadFirst),
  );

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

  const noteRefusal = (name: string, reason: DesktopVpnImportReason, subject: string | null) => {
    // The first refusal is the one the screen shows, and one already there is never replaced.
    memory.importRefusal ??= { fileName: name.slice(0, 256), reason, subject };
  };

  // Profiles AWS VPN Client already holds are added as an import would add them, minus the dialog:
  // the first-connect confirmation still names the servers before anything connects.
  const detect = Effect.fn("VpnProfiles.detect")(
    function* (document: VpnStoredDocument) {
      const candidates = yield* detector.detect.pipe(
        Effect.timeoutOption(DETECTION_TIMEOUT),
        Effect.map(Option.getOrNull),
      );
      if (candidates === null) {
        return yield* Effect.logWarning("AWS VPN Client profile detection timed out.");
      }
      if (candidates.length === 0) return;
      const detectedAt = DateTime.formatIso(yield* DateTime.now);
      const skipped = new Set([
        ...document.profiles.map((profile) => profile.name),
        ...(document.dismissedDetections ?? []),
      ]);
      const profiles = [...document.profiles];
      for (const candidate of candidates) {
        if (skipped.has(candidate.name)) continue;
        skipped.add(candidate.name);
        const verdict = judgeDetected(candidate);
        if (verdict._tag === "Refused") {
          noteRefusal(candidate.name, verdict.reason, verdict.subject);
          continue;
        }
        if (profiles.length >= DESKTOP_VPN_MAX_PROFILES || candidate._tag !== "Found") continue;
        const federated = verdict.inspection.federated || candidate.federatedAuth;
        profiles.push({
          id: profileIdFor(candidate.name, new Set(profiles.map((profile) => profile.id))),
          name: candidate.name,
          fileName: candidate.name.slice(0, 256),
          importedAt: detectedAt,
          federated,
          needsCredentials: verdict.inspection.needsCredentials && !federated,
          hostsConfirmedAt: null,
          credentials: "ask",
          profile: candidate.content,
          secrets: null,
        });
      }
      if (profiles.length > document.profiles.length) yield* persist({ ...document, profiles });
    },
    (effect) => Effect.ignoreCause(effect),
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
    const saved = yield* persist({ ...document, profiles: [...document.profiles, added] });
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
      ...document,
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
    // A removed profile's name is kept, so detection does not list it again on the next run.
    const dismissed = (document.dismissedDetections ?? []).filter((name) => name !== profile.name);
    const saved = yield* persist({
      ...document,
      profiles: document.profiles.filter((candidate) => candidate.id !== id),
      dismissedDetections: [...dismissed, profile.name].slice(-DESKTOP_VPN_MAX_PROFILES),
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

  // Not a choice the person made: a record that cannot be kept is logged by persist, never shown.
  const markActive = Effect.fn("VpnProfiles.markActive")(function* (id: string | null) {
    const document = yield* load;
    if (document === null || (document.activeProfileId ?? null) === id) return;
    const { activeProfileId: _previous, ...rest } = document;
    yield* persist(id === null ? rest : { ...rest, activeProfileId: id });
  });

  return {
    load,
    find,
    require,
    importProfile,
    remove,
    setMode,
    forget,
    remember,
    confirmHosts,
    markActive,
  };
}
