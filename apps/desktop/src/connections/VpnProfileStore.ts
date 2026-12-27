import {
  DESKTOP_VPN_MAX_PROFILE_BYTES,
  DESKTOP_VPN_MAX_PROFILES,
  DesktopVpnCredentialMode,
  DesktopVpnProfileId,
  DesktopVpnProfileName,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";

export interface VpnStoredSecrets {
  readonly username: Redacted.Redacted<string>;
  readonly password: Redacted.Redacted<string>;
}

export interface VpnStoredProfile {
  readonly id: string;
  readonly name: string;
  readonly fileName: string;
  readonly importedAt: string;
  readonly federated: boolean;
  readonly needsCredentials: boolean;
  /** When the person confirmed the profile's servers in the first-connection dialog; null until then. */
  readonly hostsConfirmedAt: string | null;
  readonly credentials: DesktopVpnCredentialMode;
  /** The .ovpn text, inline certificates and keys included. */
  readonly profile: Redacted.Redacted<string>;
  /** Never holds a one-time code or challenge answer: those are asked every time. Present only when the person chose to store credentials and answered once with `remember`. */
  readonly secrets: VpnStoredSecrets | null;
}

/** Every profile. One blob holds them all, so one write is one consistent state. */
export interface VpnStoredDocument {
  readonly profiles: ReadonlyArray<VpnStoredProfile>;
  /** Names of profiles the person removed; detection does not add them back. Oldest first. */
  readonly dismissedDetections?: ReadonlyArray<string>;
  /** The profile whose engine the helper may still run, so a restarted app can re-attach to it. */
  readonly activeProfileId?: string;
}

export class VpnProfileStoreError extends Schema.TaggedError<VpnProfileStoreError>()(
  "VpnProfileStoreError",
  {
    reason: Schema.Literals(["unavailable", "io", "corrupt"]),
    /** The `_tag` of the platform failure behind an `io` reason; its message is never kept. */
    platformReason: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    return `The VPN profile store could not be used (${this.reason}).`;
  }
}

/** VPN profiles and stored credentials persist here and nowhere else, encrypted with Electron safeStorage. */
export class VpnProfileStore extends Context.Service<
  VpnProfileStore,
  {
    readonly load: Effect.Effect<Option.Option<VpnStoredDocument>, VpnProfileStoreError>;
    readonly save: (document: VpnStoredDocument) => Effect.Effect<void, VpnProfileStoreError>;
  }
>()("@t3tools/desktop/connections/VpnProfileStore") {}

// The shape that is encrypted. Plain strings exist only between JSON and safeStorage.
const PersistedProfile = Schema.Struct({
  id: DesktopVpnProfileId,
  name: DesktopVpnProfileName,
  fileName: Schema.String.check(Schema.isMaxLength(256)),
  importedAt: Schema.String.check(Schema.isMaxLength(40)),
  federated: Schema.Boolean,
  needsCredentials: Schema.Boolean,
  // Absent in a document an earlier build wrote: read as not yet confirmed.
  hostsConfirmedAt: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(40)))),
  credentials: DesktopVpnCredentialMode,
  profile: Schema.String.check(Schema.isMaxLength(DESKTOP_VPN_MAX_PROFILE_BYTES)),
  secrets: Schema.NullOr(
    Schema.Struct({
      username: Schema.String,
      password: Schema.String,
    }),
  ),
});
const PersistedDocument = Schema.Struct({
  profiles: Schema.Array(PersistedProfile).check(Schema.isMaxLength(DESKTOP_VPN_MAX_PROFILES)),
  // Absent in a document an earlier build wrote: read as nothing dismissed.
  dismissedDetections: Schema.optionalKey(
    Schema.Array(DesktopVpnProfileName).check(Schema.isMaxLength(DESKTOP_VPN_MAX_PROFILES)),
  ),
  activeProfileId: Schema.optionalKey(DesktopVpnProfileId),
});
const PersistedJson = Schema.fromJsonString(PersistedDocument);
const decodeJson = Schema.decodeUnknownEffect(PersistedJson);
const encodeJson = Schema.encodeEffect(PersistedJson);

const revealSecrets = (secrets: VpnStoredSecrets) => ({
  username: Redacted.value(secrets.username),
  password: Redacted.value(secrets.password),
});

const optionalFieldsOf = (document: {
  readonly dismissedDetections?: ReadonlyArray<string>;
  readonly activeProfileId?: string;
}) => ({
  ...(document.dismissedDetections === undefined
    ? {}
    : { dismissedDetections: document.dismissedDetections }),
  ...(document.activeProfileId === undefined ? {} : { activeProfileId: document.activeProfileId }),
});

const reveal = (document: VpnStoredDocument): typeof PersistedDocument.Type => ({
  ...optionalFieldsOf(document),
  profiles: document.profiles.map((profile) => ({
    ...profile,
    profile: Redacted.value(profile.profile),
    secrets: profile.secrets && revealSecrets(profile.secrets),
  })),
});

const conceal = (document: typeof PersistedDocument.Type): VpnStoredDocument => ({
  ...optionalFieldsOf(document),
  profiles: document.profiles.map((profile) => ({
    ...profile,
    hostsConfirmedAt: profile.hostsConfirmedAt ?? null,
    profile: Redacted.make(profile.profile),
    secrets: profile.secrets && {
      username: Redacted.make(profile.secrets.username),
      password: Redacted.make(profile.secrets.password),
    },
  })),
});

const WEAK_LINUX_BACKENDS: ReadonlySet<string> = new Set(["basic_text", "unknown", "not_used"]);

const PlatformReasonShape = Schema.Struct({ reason: Schema.Struct({ _tag: Schema.String }) });
const hasPlatformReason = Schema.is(PlatformReasonShape);
const platformReasonOf = (error: unknown): { readonly platformReason?: string } =>
  hasPlatformReason(error) ? { platformReason: error.reason._tag } : {};

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const target = environment.vpnProfilesPath;
  const temporary = `${target}.tmp`;
  const io = (error: unknown) =>
    new VpnProfileStoreError({ reason: "io", ...platformReasonOf(error) });
  // On Linux without a keyring Electron falls back to a hardcoded password (basic_text), which
  // is obfuscation, not encryption. Only a real keyring backend counts as available.
  const backendIsSafe = Effect.fnUntraced(function* () {
    if (environment.platform !== "linux") return true;
    const backend = yield* safeStorage.selectedStorageBackend;
    return Option.isSome(backend) && !WEAK_LINUX_BACKENDS.has(backend.value);
  });
  const requireEncryption = Effect.gen(function* () {
    const available = yield* safeStorage.isEncryptionAvailable.pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!available || !(yield* backendIsSafe()))
      return yield* new VpnProfileStoreError({ reason: "unavailable" });
  });
  const corrupt = () => new VpnProfileStoreError({ reason: "corrupt" });
  const load = Effect.gen(function* () {
    const bytes = yield* fileSystem.readFile(target).pipe(
      Effect.asSome,
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(Option.none<Uint8Array>())
          : Effect.fail(io(error)),
      ),
    );
    if (Option.isNone(bytes)) return Option.none<VpnStoredDocument>();
    yield* requireEncryption;
    const text = yield* safeStorage.decryptString(bytes.value).pipe(Effect.mapError(corrupt));
    const decoded = yield* decodeJson(text).pipe(Effect.mapError(corrupt));
    return Option.some(conceal(decoded));
  }).pipe(Effect.withSpan("desktop.vpnProfileStore.load"));
  const save = Effect.fn("desktop.vpnProfileStore.save")(function* (document: VpnStoredDocument) {
    yield* requireEncryption;
    const json = yield* encodeJson(reveal(document)).pipe(Effect.mapError(io));
    const ciphertext = yield* safeStorage.encryptString(json).pipe(Effect.mapError(io));
    yield* fileSystem
      .makeDirectory(environment.stateDir, { recursive: true })
      .pipe(Effect.mapError(io));
    yield* fileSystem
      .writeFile(temporary, ciphertext, { mode: 0o600 })
      .pipe(
        Effect.andThen(fileSystem.rename(temporary, target)),
        Effect.ensuring(fileSystem.remove(temporary, { force: true }).pipe(Effect.ignore)),
        Effect.mapError(io),
      );
  });
  return VpnProfileStore.of({ load, save });
});

export const layer = Layer.effect(VpnProfileStore, make);
