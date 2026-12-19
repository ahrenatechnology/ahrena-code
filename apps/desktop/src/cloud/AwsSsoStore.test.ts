import { assert, it } from "@effect/vitest";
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

const document: AwsSsoStore.AwsSsoStoredDocument = {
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
};

const decoder = new TextDecoder();

function setup(options: { encryption?: boolean } = {}) {
  const files = new Map<string, Uint8Array>();
  const writes: Array<{ path: string; text: string; mode: number | undefined }> = [];
  const fileSystem = FileSystem.layerNoop({
    makeDirectory: () => Effect.void,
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
    selectedStorageBackend: Effect.succeedNone,
  });
  const environment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
    awsSsoPath: "/state/aws-sso.bin",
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
      for (const secret of [ACCESS, REFRESH, CLIENT_SECRET, "corp.awsapps.com"]) {
        assert.notInclude(write.text, secret);
      }
    }
    const loaded = yield* store.load;
    assert.isTrue(Option.isSome(loaded));
    const value = Option.getOrThrow(loaded);
    assert.equal(Redacted.value(value.token!.accessToken), ACCESS);
    assert.equal(Redacted.value(value.token!.refreshToken!), REFRESH);
    assert.equal(Redacted.value(value.registration!.clientSecret), CLIENT_SECRET);
    assert.deepEqual(value.setup, document.setup);
    assert.deepEqual(value.selection, document.selection);
  }).pipe(Effect.provide(fixture.layer));
});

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
