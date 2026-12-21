import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DESKTOP_VPN_MAX_PROFILE_BYTES } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as NodeUtil from "node:util";
import * as AwsVpnClientProfiles from "./AwsVpnClientProfiles.ts";
import { VALID_PROFILE } from "./test/vpnFakes.ts";

interface Entry {
  readonly ProfileName: string;
  readonly OvpnConfigFilePath: string;
  readonly FederatedAuthType?: number;
}

// A file system whose opened handle for `suffix` reports a small file yet keeps producing bytes, as a
// file does that grows between the check and the read. Only a read through that one handle, bounded by
// the cap, survives it; the whole-file readers still see the small file on disk.
const growingAfterStat =
  (suffix: string) =>
  (real: FileSystem.FileSystem): FileSystem.FileSystem => ({
    ...real,
    open: (file, options) =>
      Effect.map(real.open(file, options), (handle) =>
        file.endsWith(suffix)
          ? {
              ...handle,
              stat: Effect.map(handle.stat, (info) => ({ ...info, size: ByteSize.bytes(1) })),
              read: (buffer) => Effect.sync(() => (buffer.fill(120), buffer.length)),
              readAlloc: (size) => Effect.succeedSome(new Uint8Array(size).fill(120)),
            }
          : handle,
      ),
  });

// A home directory with AWS VPN Client's layout, built under a temporary directory.
const withHome = <A, E>(
  body: (home: {
    readonly dir: string;
    readonly client: string;
    readonly configs: string;
    readonly fileSystem: FileSystem.FileSystem;
    readonly index: (
      entries: ReadonlyArray<Entry>,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
  }) => Effect.Effect<
    A,
    E,
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
    | AwsVpnClientProfiles.AwsVpnClientProfiles
  >,
  wrapFileSystem: (real: FileSystem.FileSystem) => FileSystem.FileSystem = (real) => real,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fileSystem.makeTempDirectoryScoped();
    const client = path.join(dir, ".config", "AWSVPNClient");
    const configs = path.join(client, "OpenVpnConfigs");
    yield* fileSystem.makeDirectory(configs, { recursive: true });
    const index = (entries: ReadonlyArray<Entry>) =>
      fileSystem.writeFileString(
        path.join(client, "ConnectionProfiles"),
        JSON.stringify({ Version: "1", ConnectionProfiles: entries }),
      );
    return yield* body({ dir, client, configs, fileSystem, index }).pipe(
      Effect.provide(
        AwsVpnClientProfiles.layer.pipe(
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, dir)),
          Layer.provide(
            Layer.effect(FileSystem.FileSystem, Effect.map(FileSystem.FileSystem, wrapFileSystem)),
          ),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

// The candidates with each Found profile's text exposed, to compare what was read.
const unwrapped = (candidates: ReadonlyArray<AwsVpnClientProfiles.AwsVpnClientCandidate>) =>
  candidates.map((candidate) =>
    candidate._tag === "Found"
      ? { ...candidate, content: Redacted.value(candidate.content) }
      : candidate,
  );

// A named pipe: opening it for reading blocks until a writer appears. The finalizer opens it read-write
// so a thread still blocked in a test's open is released.
const makeFifo = (file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.acquireRelease(
      Effect.scoped(
        Effect.flatMap(ChildProcess.make("mkfifo", [file]), (handle) => handle.exitCode),
      ),
      () => Effect.scoped(fileSystem.open(file, { flag: "r+" })).pipe(Effect.ignore),
    );
  });

const detect = Effect.gen(function* () {
  const source = yield* AwsVpnClientProfiles.AwsVpnClientProfiles;
  return yield* source.detect;
});

describe("AwsVpnClientProfiles", () => {
  it.effect("#519/AC-1 reads the listed profile and the SAML mark from the index", () =>
    withHome(({ configs, fileSystem, index }) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(`${configs}/acme-prod`, VALID_PROFILE);
        yield* fileSystem.writeFileString(`${configs}/acme-saml`, VALID_PROFILE);
        yield* index([
          { ProfileName: "acme-prod", OvpnConfigFilePath: `${configs}/acme-prod` },
          {
            ProfileName: "acme-saml",
            OvpnConfigFilePath: `${configs}/acme-saml`,
            FederatedAuthType: 1,
          },
        ]);
        assert.deepStrictEqual(unwrapped(yield* detect), [
          { _tag: "Found", name: "acme-prod", content: VALID_PROFILE, federatedAuth: false },
          { _tag: "Found", name: "acme-saml", content: VALID_PROFILE, federatedAuth: true },
        ]);
      }),
    ),
  );

  it.effect(
    "#519/AC-3 never reads a file outside OpenVpnConfigs, however the path gets there",
    () =>
      withHome(({ dir, client, configs, fileSystem, index }) =>
        Effect.gen(function* () {
          const secret = `${dir}/outside`;
          yield* fileSystem.writeFileString(secret, VALID_PROFILE);
          yield* fileSystem.symlink(secret, `${configs}/linked`);
          yield* fileSystem.symlink(client, `${configs}/dir-link`);
          yield* fileSystem.writeFileString(`${client}/sibling`, VALID_PROFILE);
          yield* index([
            { ProfileName: "absolute", OvpnConfigFilePath: secret },
            { ProfileName: "dotdot", OvpnConfigFilePath: `${configs}/../../../outside` },
            { ProfileName: "symlink", OvpnConfigFilePath: `${configs}/linked` },
            { ProfileName: "dir-symlink", OvpnConfigFilePath: `${configs}/dir-link/sibling` },
            { ProfileName: "directory", OvpnConfigFilePath: configs },
          ]);
          assert.deepStrictEqual(yield* detect, [
            { _tag: "Unreadable", name: "absolute" },
            { _tag: "Unreadable", name: "dotdot" },
            { _tag: "Unreadable", name: "symlink" },
            { _tag: "Unreadable", name: "dir-symlink" },
            { _tag: "Unreadable", name: "directory" },
          ]);
        }),
      ),
  );

  it.effect("#519/AC-2 reports an oversized or missing profile file by name", () =>
    withHome(({ configs, fileSystem, index }) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(
          `${configs}/huge`,
          "x".repeat(DESKTOP_VPN_MAX_PROFILE_BYTES + 1),
        );
        yield* index([
          { ProfileName: "huge", OvpnConfigFilePath: `${configs}/huge` },
          { ProfileName: "gone", OvpnConfigFilePath: `${configs}/gone` },
        ]);
        assert.deepStrictEqual(yield* detect, [
          { _tag: "TooLarge", name: "huge" },
          { _tag: "Unreadable", name: "gone" },
        ]);
      }),
    ),
  );

  it.effect("#519/AC-4 finds nothing when the index is missing, malformed or the wrong shape", () =>
    withHome(({ client, fileSystem }) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* detect, []);
        yield* fileSystem.writeFileString(`${client}/ConnectionProfiles`, "{not json");
        assert.deepStrictEqual(yield* detect, []);
        yield* fileSystem.writeFileString(
          `${client}/ConnectionProfiles`,
          JSON.stringify({ ConnectionProfiles: [{ ProfileName: 7 }] }),
        );
        assert.deepStrictEqual(yield* detect, []);
        yield* fileSystem.writeFileString(
          `${client}/ConnectionProfiles`,
          JSON.stringify({ ConnectionProfiles: [], padding: "x".repeat(1024 * 1024) }),
        );
        assert.deepStrictEqual(yield* detect, []);
      }),
    ),
  );

  it.effect("#519/AC-3 leaves the client's files as they were", () =>
    withHome(({ client, configs, fileSystem, index }) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(`${configs}/acme-prod`, VALID_PROFILE);
        yield* fileSystem.chmod(`${configs}/acme-prod`, 0o600);
        yield* index([{ ProfileName: "acme-prod", OvpnConfigFilePath: `${configs}/acme-prod` }]);
        const before = yield* fileSystem.stat(`${configs}/acme-prod`);
        const indexBefore = yield* fileSystem.readFileString(`${client}/ConnectionProfiles`);
        yield* detect;
        const after = yield* fileSystem.stat(`${configs}/acme-prod`);
        assert.equal(after.mode, before.mode);
        assert.deepStrictEqual(after.mtime, before.mtime);
        assert.equal(yield* fileSystem.readFileString(`${client}/ConnectionProfiles`), indexBefore);
      }),
    ),
  );

  it.effect(
    "#519/AC-3 reads a profile once through its opened handle, however it grows after stat",
    () =>
      withHome(
        ({ configs, fileSystem, index }) =>
          Effect.gen(function* () {
            yield* fileSystem.writeFileString(`${configs}/growing`, VALID_PROFILE);
            yield* index([{ ProfileName: "growing", OvpnConfigFilePath: `${configs}/growing` }]);
            assert.deepStrictEqual(yield* detect, [{ _tag: "TooLarge", name: "growing" }]);
          }),
        growingAfterStat("growing"),
      ),
  );

  it.effect(
    "#519/AC-3 reads the index once through its opened handle, however it grows after stat",
    () =>
      withHome(
        ({ configs, fileSystem, index }) =>
          Effect.gen(function* () {
            yield* fileSystem.writeFileString(`${configs}/acme-prod`, VALID_PROFILE);
            yield* index([
              { ProfileName: "acme-prod", OvpnConfigFilePath: `${configs}/acme-prod` },
            ]);
            assert.deepStrictEqual(yield* detect, []);
          }),
        growingAfterStat("ConnectionProfiles"),
      ),
  );

  it.effect("#519/AC-3 keeps a profile's text out of anything that renders the candidate", () =>
    withHome(({ configs, fileSystem, index }) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(`${configs}/acme-prod`, VALID_PROFILE);
        yield* index([{ ProfileName: "acme-prod", OvpnConfigFilePath: `${configs}/acme-prod` }]);
        const [candidate] = yield* detect;
        assert.equal(candidate?._tag, "Found");
        const content = candidate?._tag === "Found" ? candidate.content : "";
        for (const rendered of [
          String(content),
          JSON.stringify(content),
          NodeUtil.inspect(content),
          JSON.stringify(candidate),
          NodeUtil.inspect(candidate, { depth: null }),
        ]) {
          assert.notInclude(rendered, "vpn.example.com");
          assert.notInclude(rendered, "BEGIN CERTIFICATE");
        }
      }),
    ),
  );

  it.effect("#519/AC-3 returns when a profile file is a named pipe, without opening it", () =>
    withHome(({ configs, fileSystem, index }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* makeFifo(`${configs}/pipe`);
          yield* fileSystem.writeFileString(`${configs}/acme-prod`, VALID_PROFILE);
          yield* index([
            { ProfileName: "pipe", OvpnConfigFilePath: `${configs}/pipe` },
            { ProfileName: "acme-prod", OvpnConfigFilePath: `${configs}/acme-prod` },
          ]);
          const detected = yield* Effect.timeoutOption(detect, "2 seconds");
          assert.isTrue(Option.isSome(detected));
          assert.deepStrictEqual(unwrapped(Option.getOrElse(detected, () => [])), [
            { _tag: "Unreadable", name: "pipe" },
            { _tag: "Found", name: "acme-prod", content: VALID_PROFILE, federatedAuth: false },
          ]);
        }),
      ),
    ),
  );

  it.effect("#519/AC-4 returns when the profile index is a named pipe, without opening it", () =>
    withHome(({ client }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* makeFifo(`${client}/ConnectionProfiles`);
          const detected = yield* Effect.timeoutOption(detect, "2 seconds");
          assert.isTrue(Option.isSome(detected));
          assert.deepStrictEqual(
            Option.getOrElse(detected, () => ["hung"]),
            [],
          );
        }),
      ),
    ),
  );
});
