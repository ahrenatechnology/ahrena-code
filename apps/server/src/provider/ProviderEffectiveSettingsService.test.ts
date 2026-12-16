import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSettingsInstanceNotFoundError,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { ServerSettingsService } from "../serverSettings.ts";
import * as ProviderEffectiveSettingsService from "./ProviderEffectiveSettingsService.ts";

const HOME = "/home/tester";
const id = ProviderInstanceId.make;

const platformError = (reason: "NotFound" | "PermissionDenied" | "Busy", path: string) =>
  PlatformError.systemError({
    _tag: reason,
    module: "FileSystem",
    method: "readFileString",
    pathOrDescriptor: path,
  });

interface Fixture {
  readonly instances?: Record<string, ProviderInstanceConfig>;
  readonly files?: Record<string, string | "denied" | "busy">;
  readonly env?: Record<string, string>;
  readonly appSettings?: Record<string, unknown>;
}

// Every mutating method fails the test; the reads serve the fixture's files.
const stubFileSystem = (
  files: NonNullable<Fixture["files"]>,
  reads: string[],
  writes: string[],
) => {
  const forbidden = (name: string) => () => {
    writes.push(name);
    return Effect.die(`the service must not call FileSystem.${name}`);
  };
  return FileSystem.makeNoop({
    readFileString: (path) => {
      reads.push(path);
      const file = files[path];
      if (file === undefined) return Effect.fail(platformError("NotFound", path));
      if (file === "denied") return Effect.fail(platformError("PermissionDenied", path));
      if (file === "busy") return Effect.fail(platformError("Busy", path));
      return Effect.succeed(file);
    },
    writeFile: forbidden("writeFile"),
    writeFileString: forbidden("writeFileString"),
    makeDirectory: forbidden("makeDirectory"),
    makeTempDirectory: forbidden("makeTempDirectory"),
    makeTempFile: forbidden("makeTempFile"),
    makeTempDirectoryScoped: forbidden("makeTempDirectoryScoped"),
    makeTempFileScoped: forbidden("makeTempFileScoped"),
    open: forbidden("open"),
    sink: () => {
      writes.push("sink");
      throw new Error("the service must not call FileSystem.sink");
    },
    remove: forbidden("remove"),
    rename: forbidden("rename"),
    copy: forbidden("copy"),
    copyFile: forbidden("copyFile"),
    symlink: forbidden("symlink"),
    link: forbidden("link"),
    truncate: forbidden("truncate"),
    chmod: forbidden("chmod"),
    chown: forbidden("chown"),
    utimes: forbidden("utimes"),
  });
};

const run = <A, E>(
  fixture: Fixture,
  use: (input: {
    readonly service: ProviderEffectiveSettingsService.ProviderEffectiveSettingsService["Service"];
    readonly reads: ReadonlyArray<string>;
    readonly writes: ReadonlyArray<string>;
  }) => Effect.Effect<A, E>,
) => {
  const reads: string[] = [];
  const writes: string[] = [];
  const layer = ProviderEffectiveSettingsService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(FileSystem.FileSystem, stubFileSystem(fixture.files ?? {}, reads, writes)),
        Path.layer,
        ServerSettingsService.layerTest({
          providerInstances: fixture.instances ?? {},
          ...fixture.appSettings,
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const service = yield* ProviderEffectiveSettingsService.ProviderEffectiveSettingsService;
    return yield* use({ service, reads, writes });
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(HostProcess.HomeDirectory, HOME),
    Effect.provideService(HostProcess.Environment, fixture.env ?? {}),
  );
};

type InstanceExtras = Partial<Omit<ProviderInstanceConfig, "driver" | "config">>;

const claude = (config: Record<string, unknown> = {}, extra: InstanceExtras = {}) =>
  ({
    driver: ProviderDriverKind.make("claudeAgent"),
    config,
    ...extra,
  }) satisfies ProviderInstanceConfig;
const codex = (config: Record<string, unknown> = {}, extra: InstanceExtras = {}) =>
  ({ driver: ProviderDriverKind.make("codex"), config, ...extra }) satisfies ProviderInstanceConfig;
const kiro = () => ({ driver: ProviderDriverKind.make("kiro") }) satisfies ProviderInstanceConfig;

const rowOf = (result: { readonly rows: ReadonlyArray<{ readonly id: string }> }, rowId: string) =>
  result.rows.find((candidate) => candidate.id === rowId) as Record<string, unknown> | undefined;

it.effect("#266/AC-1 reads the Claude instance's own settings file and returns its rows", () =>
  run(
    {
      instances: { work: claude({ homePath: "/srv/claude-work" }) },
      files: {
        "/srv/claude-work/settings.json": JSON.stringify({ model: "opus", effortLevel: "high" }),
        "/home/tester/.claude/settings.json": JSON.stringify({ model: "sonnet" }),
      },
    },
    ({ service, reads }) =>
      Effect.gen(function* () {
        const result = yield* service.read({ instanceId: id("work"), canEdit: true });
        assert.strictEqual(result.driver, "claudeAgent");
        assert.deepStrictEqual(reads, ["/srv/claude-work/settings.json"]);
        assert.include(rowOf(result, "model"), {
          value: "opus",
          source: "providerFile",
          sourcePath: "/srv/claude-work/settings.json",
        });
        assert.strictEqual(rowOf(result, "reasoningEffort")?.value, "high");
      }),
  ),
);

it.effect("#266/AC-1 reads a default instance that has no stored entry", () =>
  run(
    { files: { "/home/tester/.claude/settings.json": JSON.stringify({ model: "opus" }) } },
    ({ service }) =>
      Effect.gen(function* () {
        const result = yield* service.read({ instanceId: id("claudeAgent"), canEdit: true });
        assert.strictEqual(result.driver, "claudeAgent");
        assert.include(rowOf(result, "model"), {
          value: "opus",
          sourcePath: "~/.claude/settings.json",
        });
      }),
  ),
);

it.effect(
  "#266/AC-2 an instance home path wins over CLAUDE_CONFIG_DIR, which wins over the default",
  () =>
    Effect.gen(function* () {
      const files = {
        "/srv/instance/settings.json": JSON.stringify({ model: "from-instance" }),
        "/srv/host/settings.json": JSON.stringify({ model: "from-host" }),
        "/home/tester/.claude/settings.json": JSON.stringify({ model: "from-default" }),
      };
      const modelFor = (instance: ProviderInstanceConfig, env: Record<string, string>) =>
        run({ instances: { work: instance }, files, env }, ({ service }) =>
          service
            .read({ instanceId: id("work"), canEdit: true })
            .pipe(Effect.map((result) => rowOf(result, "model")?.value)),
        );
      assert.strictEqual(
        yield* modelFor(claude({ homePath: "/srv/instance" }), { CLAUDE_CONFIG_DIR: "/srv/host" }),
        "from-instance",
      );
      assert.strictEqual(
        yield* modelFor(claude(), { CLAUDE_CONFIG_DIR: "/srv/host" }),
        "from-host",
      );
      assert.strictEqual(yield* modelFor(claude(), {}), "from-default");
    }),
);

it.effect(
  "#266/AC-2 a CLAUDE_CONFIG_DIR set in the instance's environment wins over the host's",
  () =>
    run(
      {
        instances: {
          work: claude(
            {},
            {
              environment: [
                { name: "CLAUDE_CONFIG_DIR", value: "/srv/instance-env", sensitive: false },
              ],
            },
          ),
        },
        env: { CLAUDE_CONFIG_DIR: "/srv/host" },
        files: {
          "/srv/instance-env/settings.json": JSON.stringify({ model: "from-instance-env" }),
          "/srv/host/settings.json": JSON.stringify({ model: "from-host" }),
        },
      },
      ({ service }) =>
        Effect.gen(function* () {
          const result = yield* service.read({ instanceId: id("work"), canEdit: true });
          assert.strictEqual(rowOf(result, "model")?.value, "from-instance-env");
        }),
    ),
);

it.effect("#266/AC-2 the app's auto-compaction window wins over the host variable", () =>
  run(
    {
      instances: { work: claude({ autoCompactWindow: "300000" }) },
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" },
    },
    ({ service }) =>
      Effect.gen(function* () {
        const result = yield* service.read({ instanceId: id("work"), canEdit: true });
        assert.include(rowOf(result, "autoCompaction"), { value: "300000", source: "appSetting" });
      }),
  ),
);

it.effect("#266/AC-3 an unknown instance id fails with a typed error", () =>
  run({}, ({ service, reads }) =>
    Effect.gen(function* () {
      const error = yield* service
        .read({ instanceId: id("nope"), canEdit: true })
        .pipe(Effect.flip);
      assert.instanceOf(error, ProviderSettingsInstanceNotFoundError);
      assert.strictEqual((error as ProviderSettingsInstanceNotFoundError).instanceId, "nope");
      assert.deepStrictEqual(reads, []);
    }),
  ),
);

it.effect("#266/AC-4 the service performs no write while reading", () =>
  run(
    {
      instances: { a: claude(), b: codex() },
      files: { "/home/tester/.claude/settings.json": "{}", "/home/tester/.codex/config.toml": "" },
    },
    ({ service, writes }) =>
      Effect.gen(function* () {
        yield* service.read({ instanceId: id("a"), canEdit: true });
        yield* service.read({ instanceId: id("b"), canEdit: true });
        assert.deepStrictEqual(writes, []);
      }),
  ),
);

it.effect("a missing provider file reads as provider defaults, not as unreadable", () =>
  run({ instances: { work: claude() } }, ({ service }) =>
    Effect.gen(function* () {
      const result = yield* service.read({ instanceId: id("work"), canEdit: true });
      assert.deepStrictEqual(result.unreadableFiles, []);
      assert.strictEqual(rowOf(result, "model")?.source, "providerDefault");
    }),
  ),
);

it.effect("an unreadable or invalid file names the file and the reason, never the error text", () =>
  Effect.gen(function* () {
    const reasonFor = (content: "denied" | "busy" | string) =>
      run(
        { instances: { work: claude() }, files: { "/home/tester/.claude/settings.json": content } },
        ({ service }) =>
          service.read({ instanceId: id("work"), canEdit: true }).pipe(
            Effect.map((result) => {
              assert.strictEqual(rowOf(result, "model")?.unreadable, true);
              assert.deepStrictEqual(Object.keys(result.unreadableFiles[0] ?? {}).sort(), [
                "path",
                "reason",
              ]);
              return result.unreadableFiles[0];
            }),
          ),
      );
    assert.deepStrictEqual(yield* reasonFor("denied"), {
      path: "~/.claude/settings.json",
      reason: "permissionDenied",
    });
    assert.strictEqual((yield* reasonFor("busy"))?.reason, "unavailable");
    assert.strictEqual((yield* reasonFor("{ not json"))?.reason, "invalidContent");
  }),
);

it.effect("a provider that exposes no file reads none", () =>
  run({ instances: { kiro: kiro() } }, ({ service, reads }) =>
    Effect.gen(function* () {
      const result = yield* service.read({ instanceId: id("kiro"), canEdit: true });
      assert.strictEqual(rowOf(result, "model")?.source, "notExposed");
      assert.deepStrictEqual(reads, []);
    }),
  ),
);

// Codex launch behaviour: CodexAdapterV2.createCodexAdapterV2 and CodexDriver resolve the home from
// the instance's homePath, then CODEX_HOME in the merged environment, then ~/.codex, and a shadow
// home replaces all three as the CODEX_HOME the app-server runs with.
it.effect("Codex reads config.toml from the instance home, then CODEX_HOME, then ~/.codex", () =>
  Effect.gen(function* () {
    const files = {
      "/srv/instance/config.toml": 'model = "from-instance"',
      "/srv/host/config.toml": 'model = "from-host"',
      "/home/tester/.codex/config.toml": 'model = "from-default"',
    };
    const modelFor = (instance: ProviderInstanceConfig, env: Record<string, string>) =>
      run({ instances: { work: instance }, files, env }, ({ service }) =>
        service
          .read({ instanceId: id("work"), canEdit: true })
          .pipe(Effect.map((result) => rowOf(result, "model")?.value)),
      );
    assert.strictEqual(
      yield* modelFor(codex({ homePath: "/srv/instance" }), { CODEX_HOME: "/srv/host" }),
      "from-instance",
    );
    assert.strictEqual(yield* modelFor(codex(), { CODEX_HOME: "/srv/host" }), "from-host");
    assert.strictEqual(yield* modelFor(codex(), {}), "from-default");
  }),
);

it.effect(
  "Codex with a shadow home reads the config.toml the launched Codex reads, in the shadow home",
  () =>
    run(
      {
        instances: { work: codex({ homePath: "/srv/shared", shadowHomePath: "/srv/shadow" }) },
        files: {
          "/srv/shadow/config.toml": 'model = "from-shadow"',
          "/srv/shared/config.toml": 'model = "from-shared"',
        },
      },
      ({ service, reads }) =>
        Effect.gen(function* () {
          const result = yield* service.read({ instanceId: id("work"), canEdit: true });
          assert.deepStrictEqual(reads, ["/srv/shadow/config.toml"]);
          assert.include(rowOf(result, "model"), {
            value: "from-shadow",
            sourcePath: "/srv/shadow/config.toml",
          });
        }),
    ),
);

it.effect("Codex rows come from TOML and a TOML syntax error is an invalid file", () =>
  Effect.gen(function* () {
    const ok = yield* run(
      {
        instances: { work: codex() },
        files: { "/home/tester/.codex/config.toml": 'model = "gpt"\napproval_policy = "never"' },
      },
      ({ service }) => service.read({ instanceId: id("work"), canEdit: true }),
    );
    assert.strictEqual(rowOf(ok, "model")?.value, "gpt");
    assert.strictEqual(rowOf(ok, "permissionMode")?.value, "never");
    const broken = yield* run(
      { instances: { work: codex() }, files: { "/home/tester/.codex/config.toml": "model = " } },
      ({ service }) => service.read({ instanceId: id("work"), canEdit: true }),
    );
    assert.deepStrictEqual(broken.unreadableFiles, [
      { path: "~/.codex/config.toml", reason: "invalidContent" },
    ]);
  }),
);

// The registry marks an instance whose stored config fails to decode unavailable and never launches
// it, so no file is its settings file: the service must not borrow the default directory's file.
it.effect(
  "an instance whose stored config does not decode reads no file and invents no value",
  () =>
    Effect.gen(function* () {
      const files = {
        "/home/tester/.claude/settings.json": JSON.stringify({ model: "from-default" }),
        "/home/tester/.codex/config.toml": 'model = "from-default"',
      };
      const resultFor = (instance: ProviderInstanceConfig) =>
        run({ instances: { work: instance }, files }, ({ service, reads }) =>
          service
            .read({ instanceId: id("work"), canEdit: true })
            .pipe(Effect.map((result) => ({ result, reads: [...reads] }))),
        );
      for (const instance of [claude({ homePath: 5 }), codex({ homePath: 5 })]) {
        const { result, reads } = yield* resultFor(instance);
        assert.deepStrictEqual(reads, []);
        assert.deepStrictEqual(result.unreadableFiles, []);
        assert.include(rowOf(result, "model"), { source: "providerDefault" });
        assert.notProperty(rowOf(result, "model") ?? {}, "value");
        assert.notProperty(rowOf(result, "model") ?? {}, "sourcePath");
      }
    }),
);

it.effect(
  "a file that cannot be reached for another reason is logged by path and reason only",
  () => {
    const entries: Array<Logger.Options<unknown>> = [];
    const logger = Logger.layer([Logger.make((entry) => entries.push(entry))], {
      mergeWithExisting: false,
    });
    return run(
      {
        instances: { work: claude() },
        files: { "/home/tester/.claude/settings.json": "busy" },
      },
      ({ service }) =>
        Effect.gen(function* () {
          yield* service.read({ instanceId: id("work"), canEdit: true });
          const warnings = entries.filter((entry) => entry.logLevel === "Warn");
          assert.strictEqual(warnings.length, 1);
          const line = Logger.formatLogFmt.log(warnings[0]!);
          assert.include(line, "Provider settings file unavailable");
          assert.include(line, "~/.claude/settings.json");
          assert.include(line, "Busy");
          assert.notInclude(line, "FileSystem");
          assert.notInclude(line, "readFileString");
        }),
    ).pipe(Effect.provide(logger));
  },
);

it.effect("a missing or denied file is not logged as unavailable", () => {
  const entries: Array<Logger.Options<unknown>> = [];
  const logger = Logger.layer([Logger.make((entry) => entries.push(entry))], {
    mergeWithExisting: false,
  });
  return Effect.gen(function* () {
    for (const files of [{}, { "/home/tester/.claude/settings.json": "denied" as const }]) {
      yield* run({ instances: { work: claude() }, files }, ({ service }) =>
        service.read({ instanceId: id("work"), canEdit: true }),
      );
    }
    assert.deepStrictEqual(
      entries.filter((entry) => entry.logLevel === "Warn"),
      [],
    );
  }).pipe(Effect.provide(logger));
});
