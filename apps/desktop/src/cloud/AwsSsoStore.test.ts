import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as AwsSsoStore from "./AwsSsoStore.ts";

const ACCESS = "access-token-value-1234567890";
const REFRESH = "refresh-token-value-abcdefghij";
const CLIENT_SECRET = "client-secret-value-zzzzzzzz";

const corp: AwsSsoStore.AwsSessionRecord = {
  id: "corp",
  setup: { startUrl: "https://corp.awsapps.com/start", region: "us-east-1" },
  registration: {
    clientId: "client-id",
    clientSecret: Redacted.make(CLIENT_SECRET),
    expiresAtMs: 5_000_000,
  },
  token: {
    accessToken: Redacted.make(ACCESS),
    refreshToken: Redacted.make(REFRESH),
    expiresAtMs: 1_000_000,
  },
  selection: { accountId: "111111111111", roleName: "Admin" },
  profiles: [{ name: "work", accountId: "111111111111", roleName: "Admin" }],
};
const ahrena: AwsSsoStore.AwsSessionRecord = {
  id: "ahrena",
  setup: { startUrl: "https://ahrena.awsapps.com/start", region: "eu-west-1" },
  registration: null,
  token: {
    accessToken: Redacted.make("second-access-token-0987654321"),
    refreshToken: null,
    expiresAtMs: 2_000_000,
  },
  selection: null,
  profiles: [],
};
const document: AwsSsoStore.AwsSsoStoredDocument = { sessions: [corp, ahrena] };

const decoder = new TextDecoder();

function setup(
  options: {
    encryption?: boolean;
    platform?: NodeJS.Platform;
    backend?: Option.Option<string>;
    failDirectory?: boolean;
  } = {},
) {
  const files = new Map<string, Uint8Array>();
  const writes: Array<{ path: string; text: string; mode: number | undefined }> = [];
  const fileSystem = FileSystem.layerNoop({
    makeDirectory: () =>
      options.failDirectory === true
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "makeDirectory",
              description: `denied for ${ACCESS}`,
            }),
          )
        : Effect.void,
    writeFile: (path, data, writeOptions) => {
      writes.push({ path, text: decoder.decode(data), mode: writeOptions?.mode });
      files.set(path, data);
      return Effect.void;
    },
    rename: (from, to) => {
      const data = files.get(from);
      if (data) files.set(to, data);
      files.delete(from);
      return Effect.void;
    },
    remove: (path) => {
      files.delete(path);
      return Effect.void;
    },
    readFile: (path) => {
      const data = files.get(path);
      return data
        ? Effect.succeed(data)
        : Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFile",
            }),
          );
    },
  });
  const safeStorage = Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: Effect.succeed(options.encryption ?? true),
    encryptString: (value) =>
      Effect.succeed(new TextEncoder().encode(`v10:${btoa(value).split("").reverse().join("")}`)),
    decryptString: (value) => {
      const text = decoder.decode(value);
      return text.startsWith("v10:")
        ? Effect.succeed(atob(text.slice(4).split("").reverse().join("")))
        : Effect.fail(new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause: "bad" }));
    },
    selectedStorageBackend: Effect.succeed(options.backend ?? Option.none()),
  });
  const environment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
    awsSsoPath: "/state/aws-sso.bin",
    platform: options.platform ?? "darwin",
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]); // The service has dozens of members and the store reads only awsSsoPath.
  const layer = AwsSsoStore.layer.pipe(
    Layer.provide(Layer.mergeAll(fileSystem, safeStorage, environment)),
  );
  return { layer, files, writes };
}

it.effect("#442/AC-2 writes the token only as safeStorage ciphertext", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    yield* store.save(document);
    assert.isAbove(fixture.writes.length, 0);
    for (const write of fixture.writes) {
      assert.isTrue(write.path.startsWith("/state/"));
      assert.isFalse(write.path.includes(".aws"));
      assert.equal(write.mode, 0o600);
      assert.isTrue(write.text.startsWith("v10:"));
      for (const secret of [
        ACCESS,
        REFRESH,
        CLIENT_SECRET,
        "corp.awsapps.com",
        "second-access-token",
      ]) {
        assert.notInclude(write.text, secret);
      }
    }
    const loaded = yield* store.load;
    assert.isTrue(Option.isSome(loaded));
    const [first, second] = Option.getOrThrow(loaded).sessions;
    assert.equal(first?.id, "corp");
    assert.equal(Redacted.value(first?.token?.accessToken ?? Redacted.make("")), ACCESS);
    assert.equal(Redacted.value(first?.token?.refreshToken ?? Redacted.make("")), REFRESH);
    assert.equal(
      Redacted.value(first?.registration?.clientSecret ?? Redacted.make("")),
      CLIENT_SECRET,
    );
    assert.deepEqual(first?.setup, corp.setup);
    assert.deepEqual(first?.selection, corp.selection);
    assert.deepEqual(first?.profiles, corp.profiles);
    assert.equal(second?.id, "ahrena");
    assert.equal(
      Redacted.value(second?.token?.accessToken ?? Redacted.make("")),
      "second-access-token-0987654321",
    );
  }).pipe(Effect.provide(fixture.layer));
});

it.effect(
  "#445/AC-2 keeps an optional account name on the selection and still loads one without",
  () => {
    const fixture = setup();
    return Effect.gen(function* () {
      const store = yield* AwsSsoStore.AwsSsoStore;
      const named: AwsSsoStore.AwsSessionRecord = {
        ...corp,
        selection: { accountId: "111111111111", roleName: "Admin", accountName: "acme-producao" },
      };
      yield* store.save({ sessions: [named, ahrena, { ...corp, id: "legacy" }] });
      const loaded = Option.getOrThrow(yield* store.load).sessions;
      assert.deepEqual(loaded[0]?.selection, named.selection);
      assert.deepEqual(loaded[2]?.selection, { accountId: "111111111111", roleName: "Admin" });
      assert.notProperty(loaded[2]?.selection ?? {}, "accountName");
      assert.isTrue(fixture.writes.length > 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("#442/AC-2 writes nothing when safeStorage cannot encrypt", () => {
  const fixture = setup({ encryption: false });
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    const failure = yield* store.save(document).pipe(Effect.flip);
    assert.equal(failure.reason, "unavailable");
    assert.lengthOf(fixture.writes, 0);
    assert.equal(fixture.files.size, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("loads nothing when no document was ever saved", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    assert.isTrue(Option.isNone(yield* store.load));
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("reports a document that cannot be decrypted as corrupt, without its content", () => {
  const fixture = setup();
  fixture.files.set("/state/aws-sso.bin", new TextEncoder().encode("garbage"));
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    const failure = yield* store.load.pipe(Effect.flip);
    assert.equal(failure.reason, "corrupt");
    assert.notInclude(failure.message, "garbage");
  }).pipe(Effect.provide(fixture.layer));
});

it.effect.each([
  ["basic_text", Option.some("basic_text")],
  ["an unknown backend", Option.some("unknown")],
  ["no backend", Option.none<string>()],
] as const)("#442/AC-2 refuses to persist on Linux when the keyring is %s", ([, backend]) => {
  const fixture = setup({ platform: "linux", backend });
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    const failure = yield* store.save(document).pipe(Effect.flip);
    assert.equal(failure.reason, "unavailable");
    assert.equal(fixture.writes.length, 0);
    assert.equal(fixture.files.size, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("#442/AC-2 persists on Linux when a real keyring backs safeStorage", () => {
  const fixture = setup({ platform: "linux", backend: Option.some("gnome_libsecret") });
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    yield* store.save(document);
    assert.isAbove(fixture.writes.length, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("#442/AC-4 keeps the platform error out of the store failure", () => {
  const fixture = setup({ failDirectory: true });
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    const failure = yield* store.save(document).pipe(Effect.flip);
    assert.equal(failure.reason, "io");
    assert.equal(failure.platformReason, "PermissionDenied");
    assert.isFalse("cause" in failure);
    assert.notInclude(Cause.pretty(Cause.fail(failure)), ACCESS);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("#442/AC-2 saving without one session removes only that session from the blob", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const store = yield* AwsSsoStore.AwsSsoStore;
    yield* store.save(document);
    yield* store.save({ sessions: [{ ...corp, token: null, registration: null }, ahrena] });
    const loaded = Option.getOrThrow(yield* store.load);
    assert.isNull(loaded.sessions[0]?.token);
    assert.equal(
      Redacted.value(loaded.sessions[1]?.token?.accessToken ?? Redacted.make("")),
      "second-access-token-0987654321",
    );
  }).pipe(Effect.provide(fixture.layer));
});
