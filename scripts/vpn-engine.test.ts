import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Path from "effect/Path";
import { Command } from "effect/cli";

import type { fetchVpnEngineSources } from "./lib/vpn-engine.ts";
import { makeVpnEngineCommand } from "./vpn-engine.ts";

type FetchInput = Parameters<typeof fetchVpnEngineSources>[0];

const run = (args: ReadonlyArray<string>) => {
  const fetches: Array<FetchInput> = [];
  const command = makeVpnEngineCommand((input) => Effect.sync(() => void fetches.push(input)));
  const exit = Command.runWith(command, { version: "0.0.0" })(args).pipe(
    Effect.provide(NodeServices.layer),
    Effect.exit,
  );
  return { fetches, exit };
};

it.effect("refuses an --arch outside arm64|x64 before any fetch", () =>
  Effect.gen(function* () {
    const { fetches, exit } = run(["fetch", "--arch", "ia32", "--dir", "cache"]);
    assert.isTrue(Exit.isFailure(yield* exit));
    assert.deepStrictEqual(fetches, []);
  }),
);

it.effect("fetches for arm64 and x64", () =>
  Effect.gen(function* () {
    for (const arch of ["arm64", "x64"] as const) {
      const { fetches, exit } = run(["fetch", "--arch", arch, "--dir", "cache"]);
      assert.isTrue(Exit.isSuccess(yield* exit));
      assert.deepStrictEqual(
        fetches.map((input) => input.arch),
        [arch],
      );
    }
  }),
);

it.effect("resolves --dir to an absolute path", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const { fetches, exit } = run(["fetch", "--arch", "x64", "--dir", "native/cache"]);
    yield* exit;
    assert.strictEqual(fetches.length, 1);
    const [input] = fetches;
    assert.isTrue(path.isAbsolute(input!.directory));
    assert.strictEqual(input!.directory, path.resolve("native/cache"));
    assert.isTrue(path.isAbsolute(input!.repoRoot));
  }).pipe(Effect.provide(NodeServices.layer)),
);
