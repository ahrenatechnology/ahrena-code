import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { DesktopSsmConnectionConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeSsmConnectionStore } from "./SsmConnectionStore.ts";

const saved: DesktopSsmConnectionConfig = {
  kind: "ssh-over-ssm",
  id: "workstation",
  label: "Workstation",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  sshUser: "dev",
  forwards: [{ localPort: 14720, remotePort: 4720 }],
};

const withDirectory = <A, E>(
  use: (directory: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      return yield* use(yield* fileSystem.makeTempDirectoryScoped());
    }),
  ).pipe(Effect.provide(NodeServices.layer));

describe("#444/AC-6 the saved SSM connections", () => {
  it.effect("#444/AC-6 a store with nothing saved loads no connections", () =>
    withDirectory((directory) =>
      Effect.gen(function* () {
        const store = yield* makeSsmConnectionStore(directory);
        assert.deepEqual(yield* store.load, []);
      }),
    ),
  );

  it.effect("#444/AC-6 what is saved is loaded again, and the file is private to the user", () =>
    withDirectory((directory) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const store = yield* makeSsmConnectionStore(directory);
        yield* store.save([saved]);
        assert.deepEqual(yield* store.load, [saved]);
        const info = yield* fileSystem.stat(path.join(directory, "ssm-connections.json"));
        assert.equal(info.mode & 0o777, 0o600);
      }),
    ),
  );

  it.effect("#444/AC-6 a file that is not a valid document is corrupt, and is not guessed at", () =>
    withDirectory((directory) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.writeFileString(path.join(directory, "ssm-connections.json"), "{ nope");
        const store = yield* makeSsmConnectionStore(directory);
        const error = yield* store.load.pipe(Effect.flip);
        assert.equal(error.reason, "corrupt");
      }),
    ),
  );
});
