import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { readSshConfigTree } from "./SsmSshConfigTree.ts";

const HOME = "/home/dev";

const notFound = (path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method: "read",
    pathOrDescriptor: path,
  });

const fakeFileSystem = (files: Readonly<Record<string, string>>) => {
  const directories = new Set<string>();
  for (const file of Object.keys(files)) {
    for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
      directories.add(file.slice(0, at));
    }
  }
  const reads: string[] = [];
  const layer = FileSystem.layerNoop({
    // The service has dozens of members and the tree reads only `type` and `size` of the info.
    stat: (path) =>
      path in files
        ? Effect.succeed({ type: "File", size: BigInt(files[path]!.length) } as never)
        : directories.has(path)
          ? Effect.succeed({ type: "Directory", size: 0n } as never)
          : Effect.fail(notFound(path)),
    readFileString: (path) => {
      reads.push(path);
      return path in files ? Effect.succeed(files[path]!) : Effect.fail(notFound(path));
    },
    readDirectory: (path) => {
      if (!directories.has(path)) return Effect.fail(notFound(path));
      const prefix = `${path}/`;
      const names = new Set(
        [...Object.keys(files), ...directories]
          .filter((entry) => entry.startsWith(prefix))
          .map((entry) => entry.slice(prefix.length).split("/")[0]!),
      );
      return Effect.succeed([...names]);
    },
  });
  return { layer: Layer.merge(layer, Path.layer), reads };
};

const read = (files: Readonly<Record<string, string>>) => {
  const fake = fakeFileSystem(files);
  return readSshConfigTree(HOME).pipe(
    Effect.provide(fake.layer),
    Effect.map((result) => ({ result, reads: fake.reads })),
  );
};

const hostsOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("Host "))
    .map((line) => line.slice(5));

describe("#521/AC-1 the ssh config tree", () => {
  it.effect("#521/AC-1 follows an absolute, a ~ and a relative Include", () =>
    Effect.gen(function* () {
      const { result } = yield* read({
        [`${HOME}/.ssh/config`]: [
          "Host top",
          "Include /etc/ssh/extra.conf",
          "Include ~/shared/home.conf",
          "Include relative.conf",
        ].join("\n"),
        "/etc/ssh/extra.conf": "Host absolute",
        [`${HOME}/shared/home.conf`]: "Host tilde",
        [`${HOME}/.ssh/relative.conf`]: "Host relative",
      });
      assert.equal(result.status, "ok");
      assert.deepEqual(result.status === "ok" ? hostsOf(result.text) : [], [
        "top",
        "absolute",
        "tilde",
        "relative",
      ]);
    }),
  );

  it.effect("#521/AC-1 expands globs in lexical order and ignores hidden files", () =>
    Effect.gen(function* () {
      const { result } = yield* read({
        [`${HOME}/.ssh/config`]: "Include conf.d/*.conf",
        [`${HOME}/.ssh/conf.d/b.conf`]: "Host b",
        [`${HOME}/.ssh/conf.d/a.conf`]: "Host a",
        [`${HOME}/.ssh/conf.d/.hidden.conf`]: "Host hidden",
        [`${HOME}/.ssh/conf.d/c.txt`]: "Host text",
      });
      assert.deepEqual(result.status === "ok" ? hostsOf(result.text) : [], ["a", "b"]);
    }),
  );

  it.effect("#521/AC-1 expands a glob in a directory segment and a character class", () =>
    Effect.gen(function* () {
      const { result } = yield* read({
        [`${HOME}/.ssh/config`]: "Include ~/.ssh/team-*/host-?.conf",
        [`${HOME}/.ssh/team-a/host-1.conf`]: "Host a1",
        [`${HOME}/.ssh/team-b/host-2.conf`]: "Host b2",
        [`${HOME}/.ssh/team-b/host-22.conf`]: "Host too-long",
      });
      assert.deepEqual(result.status === "ok" ? hostsOf(result.text) : [], ["a1", "b2"]);
    }),
  );

  it.effect("#521/AC-1 an Include with an invalid character class expands to nothing", () =>
    Effect.gen(function* () {
      const { result } = yield* read({
        [`${HOME}/.ssh/config`]: "Include [z-a]*\nInclude ok.conf\nHost kept",
        [`${HOME}/.ssh/ok.conf`]: "Host included",
      });
      assert.equal(result.status, "ok");
      assert.deepEqual(result.status === "ok" ? hostsOf(result.text) : [], ["included", "kept"]);
    }),
  );

  it.effect("#521/AC-1 reads several quoted patterns on one Include line", () =>
    Effect.gen(function* () {
      const { result } = yield* read({
        [`${HOME}/.ssh/config`]: 'Include "with space.conf" plain.conf',
        [`${HOME}/.ssh/with space.conf`]: "Host spaced",
        [`${HOME}/.ssh/plain.conf`]: "Host plain",
      });
      assert.deepEqual(result.status === "ok" ? hostsOf(result.text) : [], ["spaced", "plain"]);
    }),
  );

  it.effect("#521/AC-1 a cycle stops that branch without failing the read", () =>
    Effect.gen(function* () {
      const { result, reads } = yield* read({
        [`${HOME}/.ssh/config`]: "Host main\nInclude a.conf",
        [`${HOME}/.ssh/a.conf`]: "Host a\nInclude b.conf",
        [`${HOME}/.ssh/b.conf`]: "Host b\nInclude a.conf\nInclude config",
      });
      assert.deepEqual(result.status === "ok" ? hostsOf(result.text) : [], ["main", "a", "b"]);
      assert.equal(reads.length, 3);
    }),
  );

  it.effect("#521/AC-1 stops following Include past the depth bound", () =>
    Effect.gen(function* () {
      const files: Record<string, string> = { [`${HOME}/.ssh/config`]: "Host level-0\nInclude l1" };
      for (let level = 1; level <= 20; level += 1) {
        files[`${HOME}/.ssh/l${level}`] = `Host level-${level}\nInclude l${level + 1}`;
      }
      const { result } = yield* read(files);
      const hosts = result.status === "ok" ? hostsOf(result.text) : [];
      assert.equal(hosts[0], "level-0");
      assert.isAbove(hosts.length, 4);
      assert.isBelow(hosts.length, 21);
    }),
  );

  it.effect("#521/AC-1 skips a file past the per-file size and stops at the total size", () =>
    Effect.gen(function* () {
      const big = `Host big\n${"# padding\n".repeat(30_000)}`;
      const { result } = yield* read({
        [`${HOME}/.ssh/config`]: "Host main\nInclude big.conf\nInclude small.conf",
        [`${HOME}/.ssh/big.conf`]: big,
        [`${HOME}/.ssh/small.conf`]: "Host small",
      });
      assert.deepEqual(result.status === "ok" ? hostsOf(result.text) : [], ["main", "small"]);

      const medium = "# padding\n".repeat(20_000);
      const files: Record<string, string> = {
        [`${HOME}/.ssh/config`]: Array.from(
          { length: 12 },
          (_, i) => `Include part-${i}.conf`,
        ).join("\n"),
      };
      for (let i = 0; i < 12; i += 1)
        files[`${HOME}/.ssh/part-${i}.conf`] = `Host part-${i}\n${medium}`;
      const total = yield* read(files);
      const hosts = total.result.status === "ok" ? hostsOf(total.result.text) : [];
      assert.isAbove(hosts.length, 0);
      assert.isBelow(hosts.length, 12);
    }),
  );

  it.effect(
    "#521/AC-1 a missing include target is skipped and a missing main file is reported",
    () =>
      Effect.gen(function* () {
        const present = yield* read({
          [`${HOME}/.ssh/config`]: "Include gone.conf\nHost kept",
        });
        assert.deepEqual(present.result.status === "ok" ? hostsOf(present.result.text) : [], [
          "kept",
        ]);
        const absent = yield* read({});
        assert.equal(absent.result.status, "missing");
      }),
  );
});
