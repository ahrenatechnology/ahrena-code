import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as VpnProfileStore from "./VpnProfileStore.ts";

const PROFILE_TEXT = "client\nremote vpn.example.test 1194\n<key>\nPRIVATE-KEY-BODY\n</key>\n";
const PASSWORD = "correct-horse-battery-staple";
const USERNAME = "ana.souza";
const OTP = "493021";
const encryptLikeTheFake = (text: string) =>
  new TextEncoder().encode(`v10:${btoa(text).split("").reverse().join("")}`);

const stored: VpnProfileStore.VpnStoredProfile = {
  id: "work",
  name: "work",
  fileName: "work.ovpn",
  importedAt: "2026-12-19T14:02:00.000Z",
  federated: false,
  needsCredentials: true,
  hostsConfirmedAt: "2026-12-19T14:05:00.000Z",
  credentials: "stored",
  profile: Redacted.make(PROFILE_TEXT),
  secrets: {
    username: Redacted.make(USERNAME),
    password: Redacted.make(PASSWORD),
  },
};
const federated: VpnProfileStore.VpnStoredProfile = {
  id: "aws",
  name: "aws",
  fileName: "aws.ovpn",
  importedAt: "2026-12-19T14:03:00.000Z",
  federated: true,
  needsCredentials: false,
  hostsConfirmedAt: null,
  credentials: "ask",
  profile: Redacted.make("client\nremote cvpn.example.test 443\nauth-federate\n"),
  secrets: null,
};
const document: VpnProfileStore.VpnStoredDocument = { profiles: [stored, federated] };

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
              description: `denied for ${PASSWORD}`,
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
    vpnProfilesPath: "/state/vpn-profiles.bin",
    platform: options.platform ?? "darwin",
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]); // The service has dozens of members and the store reads only these two.
  const layer = VpnProfileStore.layer.pipe(
    Layer.provide(Layer.mergeAll(fileSystem, safeStorage, environment)),
  );
  return { layer, files, writes };
}

it.effect(
  "#443/AC-1 stores profiles and credentials only as safeStorage ciphertext, mode 0600",
  () => {
    const { layer, files, writes } = setup();
    return Effect.gen(function* () {
      const store = yield* VpnProfileStore.VpnProfileStore;
      yield* store.save(document);
      const written = decoder.decode(files.get("/state/vpn-profiles.bin"));
      for (const secret of [PROFILE_TEXT, "PRIVATE-KEY-BODY", PASSWORD, USERNAME, OTP]) {
        assert.isFalse(written.includes(secret), "plaintext in the file");
        assert.isFalse(writes.some((write) => write.text.includes(secret)));
      }
      assert.isTrue(written.startsWith("v10:"));
      assert.deepEqual(
        writes.map((write) => [write.path, write.mode]),
        [["/state/vpn-profiles.bin.tmp", 0o600]],
      );
      assert.isFalse(files.has("/state/vpn-profiles.bin.tmp"));
    }).pipe(Effect.provide(layer));
  },
);

it.effect("#443/AC-1 reads back what it saved, keeping secrets redacted in memory", () => {
  const { layer } = setup();
  return Effect.gen(function* () {
    const store = yield* VpnProfileStore.VpnProfileStore;
    assert.isTrue(Option.isNone(yield* store.load));
    yield* store.save({
      ...document,
      dismissedDetections: ["acme-prod"],
      activeProfileId: "atlas",
    });
    const loaded = yield* store.load;
    assert.isTrue(Option.isSome(loaded));
    assert.deepStrictEqual(Option.getOrThrow(loaded).dismissedDetections, ["acme-prod"]);
    assert.equal(Option.getOrThrow(loaded).activeProfileId, "atlas");
    const profiles = Option.getOrThrow(loaded).profiles;
    assert.equal(Redacted.value(profiles[0]!.profile), PROFILE_TEXT);
    assert.equal(Redacted.value(profiles[0]!.secrets!.password), PASSWORD);
    assert.isFalse("challengeResponse" in profiles[0]!.secrets!);
    assert.isNull(profiles[1]!.secrets);
    assert.isTrue(profiles[1]!.federated);
    assert.isFalse(JSON.stringify(profiles).includes(PASSWORD));
    assert.isFalse(String(profiles[0]!.profile).includes("PRIVATE-KEY-BODY"));
  }).pipe(Effect.provide(layer));
});

it.effect("#443/AC-1 refuses to write when safeStorage cannot encrypt", () => {
  const { layer, files } = setup({ encryption: false });
  return Effect.gen(function* () {
    const store = yield* VpnProfileStore.VpnProfileStore;
    const failure = yield* Effect.flip(store.save(document));
    assert.equal(failure.reason, "unavailable");
    assert.equal(files.size, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("#443/AC-1 treats the Linux basic_text backend as no encryption", () => {
  const { layer, files } = setup({ platform: "linux", backend: Option.some("basic_text") });
  return Effect.gen(function* () {
    const store = yield* VpnProfileStore.VpnProfileStore;
    assert.equal((yield* Effect.flip(store.save(document))).reason, "unavailable");
    assert.equal(files.size, 0);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "#443/AC-1 reports a blob it cannot decrypt or decode as corrupt, without its content",
  () => {
    const { layer, files } = setup();
    return Effect.gen(function* () {
      const store = yield* VpnProfileStore.VpnProfileStore;
      files.set("/state/vpn-profiles.bin", new TextEncoder().encode("not ciphertext"));
      assert.equal((yield* Effect.flip(store.load)).reason, "corrupt");
      files.set(
        "/state/vpn-profiles.bin",
        new TextEncoder().encode(`v10:${btoa('{"profiles":"x"}').split("").reverse().join("")}`),
      );
      assert.equal((yield* Effect.flip(store.load)).reason, "corrupt");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "#443/AC-3 keeps the platform's message, which can echo a value, out of the failure",
  () => {
    const { layer } = setup({ failDirectory: true });
    return Effect.gen(function* () {
      const store = yield* VpnProfileStore.VpnProfileStore;
      const failure = yield* Effect.flip(store.save(document));
      assert.equal(failure.reason, "io");
      assert.equal(failure.platformReason, "PermissionDenied");
      assert.isFalse(JSON.stringify(failure).includes(PASSWORD));
      assert.isFalse(failure.message.includes(PASSWORD));
    }).pipe(Effect.provide(layer));
  },
);

it.effect("#443/AC-1 drops a challenge answer an earlier version stored", () => {
  const { layer, files } = setup();
  const legacy = JSON.stringify({
    profiles: [
      {
        id: "work",
        name: "work",
        fileName: "work.ovpn",
        importedAt: "2026-12-19T14:02:00.000Z",
        federated: false,
        needsCredentials: true,
        credentials: "stored",
        profile: PROFILE_TEXT,
        secrets: { username: USERNAME, password: PASSWORD, challengeResponse: OTP },
      },
    ],
  });
  files.set("/state/vpn-profiles.bin", encryptLikeTheFake(legacy));
  return Effect.gen(function* () {
    const store = yield* VpnProfileStore.VpnProfileStore;
    const loaded = Option.getOrThrow(yield* store.load);
    assert.equal(Redacted.value(loaded.profiles[0]!.secrets!.password), PASSWORD);
    assert.isFalse("challengeResponse" in loaded.profiles[0]!.secrets!);
    assert.isNull(loaded.profiles[0]!.hostsConfirmedAt);
  }).pipe(Effect.provide(layer));
});
