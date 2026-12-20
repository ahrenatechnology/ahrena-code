import {
  DesktopAwsAccountId,
  DesktopAwsAccountName,
  DesktopAwsProfile,
  DesktopAwsRoleName,
  DesktopAwsSessionId,
  DesktopAwsSetup,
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

export interface AwsSessionRecord {
  readonly id: string;
  readonly setup: DesktopAwsSetup;
  readonly registration: {
    readonly clientId: string;
    readonly clientSecret: Redacted.Redacted<string>;
    readonly expiresAtMs: number;
  } | null;
  readonly token: {
    readonly accessToken: Redacted.Redacted<string>;
    readonly refreshToken: Redacted.Redacted<string> | null;
    readonly expiresAtMs: number;
  } | null;
  /** The role last activated for this session; the account name is absent in older documents. */
  readonly selection: {
    readonly accountId: string;
    readonly roleName: string;
    readonly accountName?: string;
  } | null;
  /** Account and role pairs known for this session: imported from `~/.aws/config` or chosen here. */
  readonly profiles: ReadonlyArray<DesktopAwsProfile>;
}

/** Every session's record. One blob holds them all, so one write is one consistent state. */
export interface AwsSsoStoredDocument {
  readonly sessions: ReadonlyArray<AwsSessionRecord>;
}

export class AwsSsoStoreError extends Schema.TaggedError<AwsSsoStoreError>()("AwsSsoStoreError", {
  reason: Schema.Literals(["unavailable", "io", "corrupt"]),
  /** The `_tag` of the platform failure behind an `io` reason; its message is never kept. */
  platformReason: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    return `The AWS sign-in store could not be used (${this.reason}).`;
  }
}

/** SSO tokens persist here and nowhere else, encrypted with Electron safeStorage. */
export class AwsSsoStore extends Context.Service<
  AwsSsoStore,
  {
    readonly load: Effect.Effect<Option.Option<AwsSsoStoredDocument>, AwsSsoStoreError>;
    readonly save: (document: AwsSsoStoredDocument) => Effect.Effect<void, AwsSsoStoreError>;
  }
>()("@t3tools/desktop/cloud/AwsSsoStore") {}

// The shape that is encrypted. Plain strings exist only between JSON and safeStorage.
const PersistedSession = Schema.Struct({
  id: DesktopAwsSessionId,
  setup: DesktopAwsSetup,
  registration: Schema.NullOr(
    Schema.Struct({
      clientId: Schema.String,
      clientSecret: Schema.String,
      expiresAtMs: Schema.Number,
    }),
  ),
  token: Schema.NullOr(
    Schema.Struct({
      accessToken: Schema.String,
      refreshToken: Schema.NullOr(Schema.String),
      expiresAtMs: Schema.Number,
    }),
  ),
  selection: Schema.NullOr(
    Schema.Struct({
      accountId: DesktopAwsAccountId,
      roleName: DesktopAwsRoleName,
      accountName: Schema.optionalKey(DesktopAwsAccountName),
    }),
  ),
  profiles: Schema.Array(DesktopAwsProfile).check(Schema.isMaxLength(200)),
});
const PersistedDocument = Schema.Struct({
  sessions: Schema.Array(PersistedSession).check(Schema.isMaxLength(32)),
});
const PersistedJson = Schema.fromJsonString(PersistedDocument);
const decodeJson = Schema.decodeUnknownEffect(PersistedJson);
const encodeJson = Schema.encodeEffect(PersistedJson);

const revealSession = (session: AwsSessionRecord): typeof PersistedSession.Type => ({
  ...session,
  registration: session.registration && {
    ...session.registration,
    clientSecret: Redacted.value(session.registration.clientSecret),
  },
  token: session.token && {
    accessToken: Redacted.value(session.token.accessToken),
    refreshToken:
      session.token.refreshToken === null ? null : Redacted.value(session.token.refreshToken),
    expiresAtMs: session.token.expiresAtMs,
  },
});

const concealSession = (session: typeof PersistedSession.Type): AwsSessionRecord => ({
  ...session,
  registration: session.registration && {
    ...session.registration,
    clientSecret: Redacted.make(session.registration.clientSecret),
  },
  token: session.token && {
    accessToken: Redacted.make(session.token.accessToken),
    refreshToken:
      session.token.refreshToken === null ? null : Redacted.make(session.token.refreshToken),
    expiresAtMs: session.token.expiresAtMs,
  },
});

const reveal = (document: AwsSsoStoredDocument): typeof PersistedDocument.Type => ({
  sessions: document.sessions.map(revealSession),
});

const conceal = (document: typeof PersistedDocument.Type): AwsSsoStoredDocument => ({
  sessions: document.sessions.map(concealSession),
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
  const target = environment.awsSsoPath;
  const temporary = `${target}.tmp`;
  const io = (error: unknown) => new AwsSsoStoreError({ reason: "io", ...platformReasonOf(error) });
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
      return yield* new AwsSsoStoreError({ reason: "unavailable" });
  });
  const load = Effect.gen(function* () {
    const bytes = yield* fileSystem.readFile(target).pipe(
      Effect.asSome,
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(Option.none<Uint8Array>())
          : Effect.fail(io(error)),
      ),
    );
    if (Option.isNone(bytes)) return Option.none<AwsSsoStoredDocument>();
    yield* requireEncryption;
    const text = yield* safeStorage.decryptString(bytes.value).pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- decrypt and decode failures can echo token material, so only the reason is kept
      Effect.mapError(() => new AwsSsoStoreError({ reason: "corrupt" })),
    );
    const decoded = yield* decodeJson(text).pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- decrypt and decode failures can echo token material, so only the reason is kept
      Effect.mapError(() => new AwsSsoStoreError({ reason: "corrupt" })),
    );
    return Option.some(conceal(decoded));
  }).pipe(Effect.withSpan("desktop.awsSsoStore.load"));
  const save = Effect.fn("desktop.awsSsoStore.save")(function* (document: AwsSsoStoredDocument) {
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
  return AwsSsoStore.of({ load, save });
});

export const layer = Layer.effect(AwsSsoStore, make);
