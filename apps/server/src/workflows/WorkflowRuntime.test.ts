import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import WorkflowRunBuiltInMigration from "../persistence/Migrations/164_WorkflowRunBuiltIn.ts";
import WorkflowRunStartedByMigration from "../persistence/Migrations/165_WorkflowRunStartedBy.ts";
import { builtInWorkflows } from "./builtin/definitions.ts";
import { type AgentResult, WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import * as Workflows from "./Workflows.ts";
import { type WorkflowDefinition, wait, workflow } from "./workflow.ts";
import * as WorkflowStore from "./WorkflowStore.ts";

/** Waits to be let go. */
const hold = `T3.workflow("hold", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.map(T3.wait("go", { returns: Schema.String }), (said) => Option.getOrElse(said, () => "nobody")),
);
`;
const greet = (says: string) => `const { workflow } = Ahrena;
workflow("greet", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.succeed(${JSON.stringify(says)}),
);
`;

const makeInMemoryAgents = () => {
  const turns = new Map<string, Deferred.Deferred<AgentResult>>();
  const turn = (key: string) => {
    const existing = turns.get(key);
    if (existing !== undefined) return existing;
    const created = Deferred.makeUnsafe<AgentResult>();
    turns.set(key, created);
    return created;
  };
  return WorkflowAgents.of({
    start: (input) =>
      Effect.sync(() => {
        turn(input.key);
        return {
          threadId: input.thread ?? `thread-${input.key}`,
          turnId: input.key,
          ...(input.environment === undefined ? {} : { environment: input.environment }),
        };
      }),
    result: (started) => Deferred.await(turn(started.turnId)),
    interrupt: (thread) =>
      Effect.suspend(() => {
        const key = thread.turnId;
        const pending = key === undefined ? undefined : turns.get(key);
        if (pending === undefined) return Effect.succeed("ended" as const);
        return Deferred.succeed(pending, {
          ending: "stopped",
          detail: "interrupted",
          reply: "",
        }).pipe(Effect.map((stopped) => (stopped ? ("stopped" as const) : ("ended" as const))));
      }),
  });
};

const waitForProblem = (
  workflows: Workflows.Workflows["Service"],
  matches: boolean | ((problem: string | null | undefined) => boolean),
) =>
  Workflows.wholeLists(workflows.watch).pipe(
    Stream.filter((snapshot) =>
      typeof matches === "boolean"
        ? (snapshot.definition?.problem != null) === matches
        : matches(snapshot.definition?.problem),
    ),
    Stream.runHead,
  );

const makeFolder = Effect.fn("makeFolder")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-workflow-defs-" });
  const directory = path.join(home, "workflows");
  const at = (name: string) => path.join(directory, name);
  yield* fileSystem.makeDirectory(directory);
  return { fileSystem, path, home, directory, at };
});

/** A folder holding `hold.ts`, and the workflow runtime over it on a fresh database. */
const setup = Effect.fn("setup")(function* (
  options: {
    readonly wrap?: (fileSystem: FileSystem.FileSystem) => FileSystem.FileSystem;
    readonly agents?: WorkflowAgents["Service"];
    readonly store?: typeof WorkflowStore.layer;
    readonly builtIn?: ReadonlyArray<WorkflowDefinition>;
    readonly directory?: string;
  } = {},
) {
  const { fileSystem, path, home, directory, at } = yield* makeFolder();
  yield* fileSystem.writeFileString(at("hold.ts"), hold);
  const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
  yield* Effect.provide(
    Effect.andThen(WorkflowsMigration, WorkflowSkippedRunsMigration).pipe(
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
      Effect.andThen(WorkflowOpenedRunReceiptsMigration),
      Effect.andThen(WorkflowRunTagIndexMigration),
      Effect.andThen(WorkflowRunResultPreviewsMigration),
      Effect.andThen(WorkflowRunBuiltInMigration),
      Effect.andThen(WorkflowRunStartedByMigration),
    ),
    database,
  );
  const made = WorkflowRuntime.make(
    Effect.succeed((definitions) =>
      WorkflowEngine.layer(definitions, options.store).pipe(
        Layer.provide(Layer.succeed(WorkflowAgents, options.agents ?? makeInMemoryAgents())),
        Layer.provide(database),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
    options.directory ?? directory,
    Effect.succeed(true),
    Effect.succeed(options.builtIn ?? []),
  ).pipe(
    Effect.provideService(
      FileSystem.FileSystem,
      options.wrap ? options.wrap(fileSystem) : fileSystem,
    ),
  );
  return { fileSystem, at, directory, made, runtime: Layer.effectContext(made) };
});

it.effect(
  "every file in the folder defines workflows, and a saved file is verified before it runs",
  () =>
    Effect.gen(function* () {
      const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
      const { fileSystem, at, runtime } = yield* setup({
        wrap: (fileSystem) => ({
          ...fileSystem,
          watch: () => Stream.fromQueue(changed),
        }),
      });
      const writeOutside = (name: string, contents: string) =>
        fileSystem
          .writeFileString(at(name), contents)
          .pipe(Effect.andThen(Queue.offer(changed, { _tag: "Update", path: at(name) })));

      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
        yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");

        // A file that does not parse is not written, and says where it breaks.
        const broken = yield* definitions.save("greet.ts", "T3.workflow(\n  'x',\n];\n");
        assert.isFalse(broken.changed);
        assert.deepStrictEqual(
          broken.problems.map((problem) => [problem.file, problem.line]),
          [["greet.ts", 3]],
        );
        // Nor is one that defines what another file already does, or drops what a run needs.
        const twice = yield* definitions.save("again.ts", hold);
        assert.include(
          twice.problems[0]?.message ?? "",
          "hold@1 is defined twice, in again.ts and hold.ts",
        );
        const dropped = yield* definitions.save("hold.ts", greet("hello"));
        assert.include(
          dropped.problems[0]?.message ?? "",
          "hold@1 is no longer defined, and 1 of its runs",
        );
        // Nor one that exports something shaped like a workflow without what the engine walks.
        const shaped = yield* definitions.save(
          "shaped.ts",
          'export default [{ name: "shaped", version: 1, body: () => Effect.void }];\n',
        );
        assert.include(shaped.problems[0]?.message ?? "", "is not a workflow");
        // Nor one with an option nothing reads, or a time a schedule cannot fire at.
        const misspelt = yield* definitions.save(
          "misspelt.ts",
          'T3.workflow("misspelt", { version: 1, payload: Schema.Struct({}), retries: 2 }, () => Effect.void);\n',
        );
        assert.include(misspelt.problems[0]?.message ?? "", "does not take `retries`");
        const late = yield* definitions.save(
          "late.ts",
          'T3.workflow("late", { version: 1, payload: T3.Tick, triggers: [T3.daily("9am")] }, () => Effect.void);\n',
        );
        assert.include(late.problems[0]?.message ?? "", "24-hour time");
        const weekday = yield* definitions.save(
          "weekday.ts",
          'T3.workflow("weekday", { version: 1, payload: T3.Tick, triggers: [T3.daily("09:00", 1)] }, () => Effect.void);\n',
        );
        assert.include(weekday.problems[0]?.message ?? "", "options must be an object");
        const banana = yield* definitions.save(
          "banana.ts",
          'T3.workflow("banana", { version: 1, payload: T3.Tick, triggers: [T3.every("banana")] }, () => Effect.void);\n',
        );
        assert.include(banana.problems[0]?.message ?? "", 'Write one such as "5 minutes"');
        const twoHooks = yield* definitions.save(
          "hooks.ts",
          'T3.workflow("hooks", { version: 1, payload: T3.WebhookRequest, triggers: [T3.webhook("in"), T3.webhook("in")] }, () => Effect.void);\n',
        );
        assert.include(twoHooks.problems[0]?.message ?? "", 'two hooks named "in"');
        assert.include((yield* definitions.remove("hold.ts")).problems[0]?.message ?? "", "hold@1");
        assert.deepStrictEqual(
          (yield* definitions.read).files.map((file) => file.name),
          ["hold.ts"],
        );
        // The same change made outside the app is refused as a whole: the file still reads as the
        // version that runs, until it is put back.
        yield* writeOutside("hold.ts", greet("hello"));
        yield* waitForProblem(workflows, true);
        assert.deepStrictEqual(
          (yield* definitions.read).files.map((file) => file.workflows),
          [["hold@1"]],
        );
        // Only that file is held back: another file's change still runs, and the held one says why.
        const other =
          'T3.workflow("other", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n';
        // A file the folder's naming leaves out says so, instead of never running without a word.
        yield* fileSystem.writeFileString(at("my flow.ts"), other);
        assert.deepStrictEqual(yield* definitions.save("other.ts", other), {
          changed: true,
          problems: [],
        });
        yield* workflows.start("other", {}, { idempotencyKey: "o" });
        assert.deepStrictEqual(
          (yield* definitions.read).files.map((file) => [file.name, file.problems.length]),
          [
            ["hold.ts", 1],
            ["other.ts", 0],
          ],
        );
        assert.deepStrictEqual(
          (yield* definitions.read).problems.map((problem) => problem.file),
          ["my flow.ts"],
        );
        yield* fileSystem.remove(at("my flow.ts"));
        assert.deepStrictEqual(yield* definitions.remove("other.ts"), {
          changed: true,
          problems: [],
        });
        yield* writeOutside("hold.ts", hold);
        yield* waitForProblem(workflows, false);
        // A change outside the app that defines a version twice in one file is held back too.
        yield* writeOutside("hold.ts", hold + hold);
        yield* waitForProblem(workflows, true);
        assert.deepStrictEqual(
          (yield* definitions.read).files.map((file) => file.workflows),
          [["hold@1"]],
        );
        yield* writeOutside("hold.ts", hold);
        yield* waitForProblem(workflows, false);

        // A new file that passes is there from now on, and what it defines can be started.
        const saved = { changed: true, problems: [] };
        assert.deepStrictEqual(yield* definitions.save("greet.ts", greet("hello")), saved);
        assert.equal(yield* fileSystem.readFileString(at("greet.ts")), greet("hello"));
        const greeted = yield* workflows.start("greet", {}, { idempotencyKey: "g" });
        const done = yield* workflows.waitFor(greeted.runId, (run) => run.status === "completed");
        assert.equal(done.result, "hello");
        // The run that was waiting came through the reload and can still be let go.
        yield* workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
        const freed = yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
        assert.equal(freed.result, "go on");

        // Someone breaks a file outside the app: its last good version keeps running, and the
        // other files go on changing.
        yield* writeOutside("greet.ts", "T3.workflow(");
        yield* waitForProblem(workflows, true);
        const read = yield* definitions.read;
        assert.deepStrictEqual(
          read.files.map((file) => [file.name, file.problems.length]),
          [
            ["greet.ts", 1],
            ["hold.ts", 0],
          ],
        );
        const still = yield* workflows.start("greet", {}, { idempotencyKey: "g2" });
        assert.equal(
          (yield* workflows.waitFor(still.runId, (run) => run.status === "completed")).result,
          "hello",
        );
        // And fixes it, saying something else, this time as the file's one default export.
        yield* writeOutside(
          "greet.ts",
          greet("hi").replace("\nworkflow(", "\nexport default workflow("),
        );
        yield* waitForProblem(workflows, false);
        const fixed = yield* workflows.start("greet", {}, { idempotencyKey: "g3" });
        assert.equal(
          (yield* workflows.waitFor(fixed.runId, (run) => run.status === "completed")).result,
          "hi",
        );
        // A file taken away takes its workflows with it.
        assert.deepStrictEqual(yield* definitions.remove("greet.ts"), saved);
        const gone = yield* workflows
          .start("greet", {}, { idempotencyKey: "g4" })
          .pipe(Effect.flip);
        assert.equal(gone._tag, "WorkflowNotRegisteredError");
        // With no file left, nothing runs, and the runs that ended can still be read.
        assert.deepStrictEqual(yield* definitions.remove("hold.ts"), saved);
        assert.equal((yield* workflows.get(held.runId)).run.status, "completed");
        assert.includeMembers(
          (yield* workflows.list()).map((run) => run.runId),
          [held.runId, greeted.runId],
        );
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// Vitest's module runner loads a file its own way; only Node keeps a CommonJS file by its path.
it.live("a file without imports or exports loads again after it changes", () =>
  Effect.gen(function* () {
    const { at, fileSystem } = yield* makeFolder();
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* fileSystem.writeFileString(at("greet.ts"), greet("hi"));
    const twice = `
      import * as NodeFS from "node:fs";
      import * as NodeServices from "@effect/platform-node/NodeServices";
      import * as Effect from "effect/Effect";
      import { loadDefinitions } from ${JSON.stringify(new URL("./WorkflowRuntime.ts", import.meta.url).href)};
      const file = process.argv.at(-1);
      const program = Effect.gen(function* () {
        const first = yield* loadDefinitions(file, 1);
        NodeFS.writeFileSync(file, NodeFS.readFileSync(file, "utf8").replace('"hi"', '"hello"'));
        const second = yield* loadDefinitions(file, 2);
        return [first.length, second.length];
      });
      console.log(JSON.stringify(await Effect.runPromise(Effect.provide(program, NodeServices.layer))));
    `;
    const child = yield* spawner.spawn(
      ChildProcess.make(
        process.execPath,
        ["--input-type=module", "--eval", twice, at("greet.ts")],
        { cwd: import.meta.dirname },
      ),
    );
    const [stdout, stderr] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: "unbounded" },
    );
    assert.equal(stdout.trim(), "[1,1]", stderr);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// A helper whose name ends in the file's name is named first in the stack, but is not the file.
it.effect("a load error points at the file's line, not a helper whose name ends the same", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup();
    yield* fileSystem.writeFileString(
      at("_greet.ts"),
      'export const fail = () => {\n  throw new Error("no");\n};\n',
    );
    yield* fileSystem.writeFileString(
      at("greet.ts"),
      'import { fail } from "./_greet.ts";\n\nfail();\n',
    );
    const { files } = yield* Effect.flatMap(
      WorkflowRuntime.WorkflowDefinitions,
      (definitions) => definitions.read,
    ).pipe(Effect.provide(runtime), Effect.scoped);
    assert.deepStrictEqual(
      files
        .find((file) => file.name === "greet.ts")
        ?.problems.map((problem) => [problem.file, problem.line]),
      [["greet.ts", 3]],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a definition without a payload is reported and keeps the other files' workflows", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup();
    yield* fileSystem.writeFileString(
      at("nopayload.ts"),
      'T3.workflow("nopayload", { version: 1 }, () => Effect.succeed("hi"));\n',
    );
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const started = yield* workflows
        .start("hold", {}, { idempotencyKey: "h" })
        .pipe(Effect.mapError(String), Effect.exit);
      assert.isTrue(Exit.isSuccess(started), String(started));
      const { files } = yield* Effect.flatMap(
        WorkflowRuntime.WorkflowDefinitions,
        (definitions) => definitions.read,
      );
      assert.include(
        files
          .find((file) => file.name === "nopayload.ts")
          ?.problems.map((problem) => problem.message)
          .join("\n") ?? "",
        "payload",
      );
    }).pipe(Effect.provide(runtime), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// Node keeps an imported module by its address, so a helper the file imports must load again too.
it.live("a file loads again with the current version of the helpers it imports", () =>
  Effect.gen(function* () {
    const { at, fileSystem } = yield* makeFolder();
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* fileSystem.writeFileString(at("_helpers.ts"), 'export const x = "old";\n');
    yield* fileSystem.writeFileString(
      at("demo.ts"),
      'import { x } from "./_helpers.ts";\nT3.workflow("demo", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.succeed(x));\n',
    );
    const twice = `
      import * as NodeFS from "node:fs";
      import * as NodePath from "node:path";
      import * as NodeServices from "@effect/platform-node/NodeServices";
      import * as Effect from "effect/Effect";
      import { loadDefinitions } from ${JSON.stringify(new URL("./WorkflowRuntime.ts", import.meta.url).href)};
      const file = process.argv.at(-1);
      const helpers = NodePath.join(NodePath.dirname(file), "_helpers.ts");
      const program = Effect.gen(function* () {
        const first = yield* loadDefinitions(file, 1);
        NodeFS.writeFileSync(helpers, 'export const x = "new";\\nexport const y = "added";\\n');
        NodeFS.writeFileSync(file, NodeFS.readFileSync(file, "utf8").replace("{ x }", "{ x, y }").replace("version: 1", "version: 2"));
        const second = yield* loadDefinitions(file, 2).pipe(
          Effect.map((loaded) => loaded.map((definition) => definition.version)),
          Effect.catchCause((cause) => Effect.succeed(String(cause))),
        );
        return [first.map((definition) => definition.version), second];
      });
      console.log(JSON.stringify(await Effect.runPromise(Effect.provide(program, NodeServices.layer))));
    `;
    const child = yield* spawner.spawn(
      ChildProcess.make(process.execPath, ["--input-type=module", "--eval", twice, at("demo.ts")], {
        cwd: import.meta.dirname,
      }),
    );
    const [stdout, stderr] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: "unbounded" },
    );
    assert.equal(stdout.trim(), "[[1],[2]]", stderr);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a change held back by a run goes in once that run ends, with no further edit", () =>
  Effect.gen(function* () {
    // The folder's changes are told by hand, so the test does not hang on a watcher starting.
    const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
    const { fileSystem, at, runtime } = yield* setup({
      wrap: (fileSystem) => ({
        ...fileSystem,
        watch: () => Stream.fromQueue(changed),
      }),
    });
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");
      yield* fileSystem.writeFileString(at("hold.ts"), greet("hello"));
      yield* Queue.offer(changed, { _tag: "Update", path: at("hold.ts") });
      yield* waitForProblem(workflows, true);
      yield* workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
      // Nothing is told of the folder now: the held change goes in on its own.
      yield* waitForProblem(workflows, false);
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.workflows),
        [["greet@1"]],
      );
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// A rescan loads a file again only when it or a helper it imports changed, so a load that fails
// on a missing helper must count that helper as imported for its creation to be seen.
it.live("a load that cannot find a helper counts it among the files it imports", () =>
  Effect.gen(function* () {
    const { at, fileSystem } = yield* makeFolder();
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* fileSystem.writeFileString(
      at("demo.ts"),
      'import { value } from "./helpers/value.ts";\nT3.workflow("demo", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.succeed(value));\n',
    );
    const twice = `
      import * as NodeFS from "node:fs";
      import * as NodePath from "node:path";
      import * as NodeServices from "@effect/platform-node/NodeServices";
      import * as Effect from "effect/Effect";
      import { loadDefinitions } from ${JSON.stringify(new URL("./WorkflowRuntime.ts", import.meta.url).href)};
      const file = NodeFS.realpathSync(process.argv.at(-1));
      const helpers = NodePath.join(NodePath.dirname(file), "helpers");
      const program = Effect.gen(function* () {
        const missing = new Set();
        const failed = yield* loadDefinitions(file, 1, missing).pipe(Effect.flip);
        NodeFS.mkdirSync(helpers);
        NodeFS.writeFileSync(NodePath.join(helpers, "value.ts"), 'export const value = "ready";\\n');
        const found = new Set();
        const loaded = yield* loadDefinitions(file, 2, found);
        return [
          failed._tag,
          [...missing].map((path) => NodePath.relative(NodePath.dirname(file), path)),
          [...found].map((path) => NodePath.relative(NodePath.dirname(file), path)),
          loaded.length,
        ];
      });
      console.log(JSON.stringify(await Effect.runPromise(Effect.provide(program, NodeServices.layer))));
    `;
    const child = yield* spawner.spawn(
      ChildProcess.make(process.execPath, ["--input-type=module", "--eval", twice, at("demo.ts")], {
        cwd: import.meta.dirname,
      }),
    );
    const [stdout, stderr] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: "unbounded" },
    );
    assert.equal(
      stdout.trim(),
      JSON.stringify([
        "WorkflowDefinitionsLoadError",
        ["helpers/value.ts"],
        ["helpers/value.ts"],
        1,
      ]),
      stderr,
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("with no engine up, a change still keeps a version a waiting run needs", () =>
  Effect.gen(function* () {
    const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
    let failing = false;
    const store = Layer.effect(
      WorkflowStore.WorkflowStore,
      Effect.suspend(() =>
        failing ? Effect.die(new Error("database temporarily unavailable")) : WorkflowStore.make,
      ),
    );
    const { fileSystem, at, runtime } = yield* setup({
      wrap: (fileSystem) => ({ ...fileSystem, watch: () => Stream.fromQueue(changed) }),
      store,
    });
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");
      // The replacement and the restore both fail, so no engine is left to ask about runs.
      failing = true;
      yield* fileSystem.writeFileString(at("greet.ts"), greet("hello"));
      yield* Queue.offer(changed, { _tag: "Create", path: at("greet.ts") });
      yield* waitForProblem(workflows, (text) => text?.includes("engine did not start") === true);
      yield* fileSystem.writeFileString(at("hold.ts"), greet("bye").replace('"greet"', '"bye"'));
      yield* Queue.offer(changed, { _tag: "Update", path: at("hold.ts") });
      failing = false;
      yield* waitForProblem(
        workflows,
        (text) => text?.includes("hold@1 is no longer defined") === true,
      );
      yield* workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
      assert.equal(
        (yield* workflows.waitFor(held.runId, (run) => run.status === "completed")).result,
        "go on",
      );
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a reload does not wait for an agent that is still at work, and its step ends with the turn",
  () =>
    Effect.gen(function* () {
      const ended = yield* Deferred.make<AgentResult>();
      const started = yield* Deferred.make<void>();
      const { fileSystem, at, runtime } = yield* setup({
        agents: {
          start: (input) =>
            Effect.as(Deferred.succeed(started, undefined), {
              threadId: "thread",
              turnId: input.key,
            }),
          result: () => Deferred.await(ended),
          interrupt: () => Effect.succeed("stopped" as const),
        },
      });
      yield* fileSystem.writeFileString(
        at("helper.ts"),
        `T3.workflow("helper", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.map(T3.agent("work", { brief: "Do it.", project: "p" }), (done) => done.value),
);
`,
      );
      const ticking = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.raceFirst(effect, Effect.forever(TestClock.adjust("1 second")));
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const helped = yield* ticking(
          Effect.gen(function* () {
            const run = yield* workflows.start("helper", {}, { idempotencyKey: "a" });
            yield* Deferred.await(started);
            yield* workflows.waitFor(run.runId, (row) => row.status === "waiting");
            return run;
          }),
        );

        // The test clock stands still during the save, so an engine that waited for the agent's
        // step to finish would never stop: the step is not given up on, and the turn does not end.
        // The swap cannot be interrupted, so a stuck save is unblocked by ending the turn.
        const saving = yield* Effect.forkChild(definitions.save("greet.ts", greet("hello")));
        const saved = yield* Fiber.await(saving).pipe(
          Effect.timeoutOption("10 seconds"),
          TestClock.withLive,
        );
        if (Option.isNone(saved)) {
          yield* Deferred.succeed(ended, { ending: "completed", detail: "", reply: "late" });
          yield* ticking(Fiber.await(saving));
          assert.fail("The reload waited for the agent's turn to end.");
        }
        assert.isTrue(Exit.isSuccess(saved.value) && saved.value.value.changed);
        assert.equal((yield* workflows.get(helped.runId)).run.status, "waiting");

        // The turn ends after the reload, and the new engine carries its result into the run.
        yield* Deferred.succeed(ended, { ending: "completed", detail: "", reply: "all done" });
        const done = yield* ticking(
          workflows.waitFor(helped.runId, (run) => run.status === "completed"),
        );
        assert.equal(done.result, "all done");
      }).pipe(Effect.provide(runtime), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("cancellation stops linked launches and corrections acknowledged late", () =>
  Effect.gen(function* () {
    for (const late of ["work/0", "work/0/correct/0"]) {
      const started = yield* Deferred.make<void>();
      const reply = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();
      const stops: Array<Parameters<WorkflowAgents["Service"]["interrupt"]>[0]> = [];
      const store = Layer.effect(
        WorkflowStore.WorkflowStore,
        Effect.map(WorkflowStore.make, (real) =>
          WorkflowStore.WorkflowStore.of({
            ...real,
            stepThread: (...args) =>
              real
                .stepThread(...args)
                .pipe(
                  Effect.tap(() =>
                    args[4].endsWith(`/${late}`)
                      ? Deferred.succeed(recorded, undefined)
                      : Effect.void,
                  ),
                ),
          }),
        ),
      );
      const { fileSystem, at, runtime } = yield* setup({
        agents: {
          start: (input) =>
            (input.key.endsWith(`/${late}`)
              ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(reply)))
              : Effect.void
            ).pipe(Effect.as({ threadId: "thread", environment: "env-b", turnId: input.key })),
          result: () => Effect.succeed({ ending: "completed", detail: "", reply: "" }),
          interrupt: (turn) =>
            Effect.sync(() => {
              if (!turn.turnId?.endsWith(`/${late}`)) return "ended" as const;
              stops.push(turn);
              return "stopped" as const;
            }),
        },
        store,
      });
      yield* fileSystem.writeFileString(
        at("helper.ts"),
        `T3.workflow("helper", { version: 1, payload: Schema.Struct({}) }, () =>
  Effect.asVoid(T3.agent("work", { brief: "Do it.", project: "p", environment: "env-b", returns: Schema.Struct({ head: Schema.String }) })),
);
`,
      );
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start("helper", {}, { idempotencyKey: late });
        yield* Deferred.await(started);
        yield* workflows.cancel(runId);
        yield* Deferred.succeed(reply, undefined);
        yield* Deferred.await(recorded);
        yield* workflows.sweep;
        assert.deepStrictEqual(stops, [
          { threadId: "thread", environment: "env-b", turnId: `${runId}/${late}` },
        ]);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "workflows are off until turned on, and a run left waiting when they are turned off goes on once they are on again",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, directory, made } = yield* setup();
      // Its top level counts the times it was loaded.
      yield* fileSystem.writeFileString(
        at("counted.ts"),
        "globalThis.t3GatedLoads = (globalThis.t3GatedLoads ?? 0) + 1;\nexport default [];\n",
      );
      const loads = () => (globalThis as { t3GatedLoads?: number }).t3GatedLoads ?? 0;
      yield* Effect.gen(function* () {
        const { turn, context } = yield* WorkflowRuntime.gate(made, directory);
        const workflows = Context.get(context, Workflows.Workflows);
        const definitions = Context.get(context, WorkflowRuntime.WorkflowDefinitions);
        const start = workflows.start("hold", {}, { idempotencyKey: "h" });

        assert.equal((yield* Effect.flip(start)).message, Workflows.OFF);
        assert.equal((yield* Effect.flip(workflows.list())).message, Workflows.OFF);
        assert.deepStrictEqual((yield* definitions.read).files, []);
        assert.equal(loads(), 0);

        yield* turn(true);
        assert.equal(loads(), 1);
        const held = yield* start;
        yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");

        yield* turn(false);
        const signal = workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
        assert.equal((yield* Effect.flip(signal)).message, Workflows.OFF);

        yield* turn(true);
        yield* signal;
        const freed = yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
        assert.equal(freed.result, "go on");
      }).pipe(Effect.scoped, Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "#658/AC-3 a client starts a run once, with the payload checked and refused while off",
  () =>
    Effect.gen(function* () {
      const { directory, made } = yield* setup({
        builtIn: [
          workflow(
            "shipped",
            { version: 1, payload: Schema.Struct({ project: Schema.NonEmptyString }) },
            () => Effect.void,
          ),
        ],
      });
      yield* Effect.gen(function* () {
        const { turn, context } = yield* WorkflowRuntime.gate(made, directory);
        const workflows = Context.get(context, Workflows.Workflows);
        const start = (payload: Schema.Json) =>
          Workflows.startRequested(workflows, {
            workflow: "shipped",
            payload,
            idempotencyKey: "key-1",
          });

        const off = yield* Effect.flip(start({ project: "p1" }));
        assert.deepStrictEqual([off._tag, off.message], ["WorkflowRequestError", Workflows.OFF]);

        yield* turn(true);
        const refused = yield* Effect.flip(start({ project: "" }));
        assert.include(refused.message, "The payload does not fit workflow shipped");
        assert.deepStrictEqual(yield* workflows.list(), []);

        const first = yield* start({ project: "p1" });
        const again = yield* start({ project: "p1" });
        assert.strictEqual(again.runId, first.runId);
        assert.deepStrictEqual(
          (yield* workflows.list()).map((run) => run.runId),
          [first.runId],
        );
      }).pipe(Effect.scoped, Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// A file that registers three workflows from two calls: one spelled out, and one inside a `map`
// whose name and versions the source does not spell out. Only the line each was registered from
// tells the second and third apart from the call count.
const shipped = `const { workflow, step } = T3;
const NAME = ["sh", "ip"].join("");
export default [
  workflow("ship", { version: 1, payload: Schema.Struct({}), returns: Schema.Void }, () =>
    step("pack", { returns: Schema.Void }, Effect.void),
  ),
  ...[2, 3].map((version) =>
    workflow(NAME, { version, payload: Schema.Struct({}), returns: Schema.Void }, () =>
      step("pack-and-label", { returns: Schema.Void }, Effect.void),
    ),
  ),
];
`;

/** The runtime over a folder whose changes are announced by hand, and what it takes to wait for one. */
const watched = Effect.fn("watched")(function* () {
  const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
  const folder = yield* setup({
    wrap: (fileSystem) => ({
      ...fileSystem,
      watch: () => Stream.fromQueue(changed),
    }),
  });
  const write = (name: string, contents: string) =>
    folder.fileSystem
      .writeFileString(folder.at(name), contents)
      .pipe(Effect.andThen(Queue.offer(changed, { _tag: "Update", path: folder.at(name) })));
  return { ...folder, write };
});

/** The names of a graph's nodes other than its entries. */
const stepsOf = (graph: {
  readonly nodes: ReadonlyArray<{ kind: string; name?: string | undefined }>;
}) => graph.nodes.filter((node) => node.kind !== "trigger").map((node) => node.name);

it.effect("#126/AC-1 workflows.graph serves the graph of a registered workflow", () =>
  Effect.gen(function* () {
    const { runtime } = yield* watched();
    yield* Effect.gen(function* () {
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const graph = yield* definitions.graph("hold", 1);
      assert.strictEqual(graph.workflow, "hold");
      assert.strictEqual(graph.version, 1);
      assert.deepStrictEqual(
        graph.entries.map((id) => graph.nodes.find((node) => node.id === id)?.label),
        ["started by hand"],
      );
      assert.deepStrictEqual(stepsOf(graph), ["go"]);
      // A workflow nobody registered is refused in words that name only the request.
      const missing = yield* Effect.flip(definitions.graph("nothing", 7));
      assert.strictEqual(missing.message, "No workflow nothing@7 is registered.");
    }).pipe(Effect.provide(runtime), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "#126/AC-5 each workflow of a file gets its own graph, also when its name is computed",
  () =>
    Effect.gen(function* () {
      const { runtime, write } = yield* watched();
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const before = (yield* definitions.read).revision;
        yield* write("ship.ts", shipped);
        yield* Workflows.wholeLists(workflows.watch).pipe(
          Stream.filter((snapshot) => (snapshot.definition?.revision ?? 0) > before),
          Stream.runHead,
        );
        const first = yield* definitions.graph("ship", 1);
        const second = yield* definitions.graph("ship", 2);
        const third = yield* definitions.graph("ship", 3);
        assert.deepStrictEqual(
          [first.workflow, first.version, stepsOf(first)],
          ["ship", 1, ["pack"]],
        );
        assert.deepStrictEqual(
          [second.workflow, second.version, stepsOf(second)],
          ["ship", 2, ["pack-and-label"]],
        );
        assert.deepStrictEqual(
          [third.workflow, third.version, stepsOf(third)],
          ["ship", 3, ["pack-and-label"]],
        );
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("#126/AC-6 a file that no longer loads is read from the version that did", () =>
  Effect.gen(function* () {
    const { runtime, write } = yield* watched();
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const after = (revision: number) =>
        Workflows.wholeLists(workflows.watch).pipe(
          Stream.filter((snapshot) => (snapshot.definition?.revision ?? 0) > revision),
          Stream.runHead,
        );
      const first = (yield* definitions.read).revision;
      yield* write("ship.ts", shipped);
      yield* after(first);
      const good = yield* definitions.graph("ship", 2);
      const second = (yield* definitions.read).revision;
      yield* write("ship.ts", "T3.workflow(\n  'x',\n];\n");
      yield* after(second);
      assert.isTrue((yield* definitions.read).files.some((file) => file.problems.length > 0));
      assert.deepStrictEqual(yield* definitions.graph("ship", 2), good);
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const shippedWith = (version: number) =>
  workflow("built-in", { version, payload: Schema.Struct({}), returns: Schema.String }, () =>
    Effect.succeed("ours"),
  );
const named = (name: string, version = 1) =>
  `Ahrena.workflow("${name}", { version: ${version}, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.succeed("theirs"));\n`;

it.effect("#605/AC-5 a file cannot take a built-in's name, and everything else keeps loading", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup({ builtIn: [shippedWith(1)] });
    // A newer version would be the one a start by name runs, so no version is free.
    yield* fileSystem.writeFileString(at("mine.ts"), named("built-in", 2));
    yield* fileSystem.writeFileString(at("other.ts"), named("other"));
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const resultOf = Effect.fnUntraced(function* (name: string) {
        const { runId } = yield* workflows.start(name, {}, { idempotencyKey: name });
        return (yield* workflows.waitFor(runId, (run) => run.endedAt !== null)).result;
      });
      assert.strictEqual(yield* resultOf("built-in"), "ours");
      assert.strictEqual(yield* resultOf("other"), "theirs");
      const { files, problem } = yield* definitions.read;
      const refused = files.find((file) => file.name === "mine.ts");
      assert.deepStrictEqual(refused?.workflows, []);
      assert.include(refused?.problems[0]?.message ?? "", "built-in@2 in mine.ts");
      assert.include(problem ?? "", "mine.ts");
      const saved = yield* definitions.save("again.ts", named("built-in"));
      assert.isFalse(saved.changed);
      assert.include(saved.problems[0]?.message ?? "", "ships with the server");
      const drawn = yield* Effect.flip(definitions.graph("built-in", 1));
      assert.include(drawn.message, "ships with the server");
      // A run of a built-in is a run of something defined, so it holds no file back.
      assert.isTrue((yield* definitions.save("more.ts", named("more"))).changed);
      assert.strictEqual(yield* resultOf("more"), "theirs");
      assert.strictEqual(yield* resultOf("built-in"), "ours");
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("#605/AC-1 built-ins run with no user folder, an empty one or one that cannot run", () =>
  Effect.gen(function* () {
    const starts = (made: Effect.Success<ReturnType<typeof setup>>, name = "built-in") =>
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(name, {}, { idempotencyKey: name });
        return (yield* workflows.waitFor(runId, (run) => run.endedAt !== null)).result;
      }).pipe(
        Effect.provide(made.runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    const builtIn = [shippedWith(1)];

    const empty = yield* setup({ builtIn });
    yield* empty.fileSystem.remove(empty.at("hold.ts"));
    assert.strictEqual(yield* starts(empty), "ours");

    const missing = yield* setup({ builtIn, directory: "/proc/no-workflows-here" });
    assert.strictEqual(yield* starts(missing), "ours");

    const broken = yield* setup({ builtIn });
    yield* broken.fileSystem.writeFileString(broken.at("hold.ts"), "Ahrena.workflow(\n");
    assert.strictEqual(yield* starts(broken), "ours");

    // Each of these the engine refuses to start with, so what it can run without them runs.
    const unstartable = { ...shippedWith(1), payload: undefined } as never;
    const refusedFile = yield* setup({ builtIn });
    yield* refusedFile.fileSystem.writeFileString(
      refusedFile.at("hold.ts"),
      "export default { ...Ahrena.workflow('bad', { version: 1, payload: Schema.Struct({}) }, () => Effect.void), payload: undefined };\n",
    );
    assert.strictEqual(yield* starts(refusedFile), "ours");
    const refusedBuiltIn = yield* setup({ builtIn: [unstartable] });
    yield* refusedBuiltIn.fileSystem.writeFileString(refusedBuiltIn.at("mine.ts"), named("mine"));
    assert.strictEqual(yield* starts(refusedBuiltIn, "mine"), "theirs");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

/** A server restart: a second runtime over the same database, with these built-ins shipped. */
const restarted = (made: Effect.Success<ReturnType<typeof setup>>) =>
  Layer.effectContext(made.made);
const waiting = (name: string, says: string) =>
  `Ahrena.workflow("${name}", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.map(Ahrena.wait("go", { returns: Schema.String }), () => "${says}"));\n`;
// Breaks the body outside a step, which pauses the run, when asked to; waits otherwise. Its
// cleanup always fails, so a cancel leaves one pending.
const userDelivery = `Ahrena.workflow("deliver-issue", { version: 1, payload: Schema.Struct({ pause: Schema.Boolean }), returns: Schema.String, onEnd: () => Effect.die(new Error("not yet")) }, ({ pause }) => pause ? Effect.die(new Error("broke")) : Effect.map(Ahrena.wait("go", { returns: Schema.String }), () => "theirs"));\n${waiting("deliver-issue", "theirs").replace("version: 1", "version: 2")}`;

it.effect("#630/AC-1 #630/AC-2 a built-in never takes over the run of a user workflow", () =>
  Effect.gen(function* () {
    const ran: Array<string> = [];
    const builtIn: Array<WorkflowDefinition> = [];
    const made = yield* setup({ builtIn });
    const { fileSystem, at, runtime } = made;
    yield* fileSystem.writeFileString(at("mine.ts"), userDelivery);
    const before = yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const start = (key: string, pause: boolean) =>
        workflows.start("deliver-issue", { pause }, { idempotencyKey: key, version: 1 });
      const open = yield* start("open", false);
      const paused = yield* start("paused", true);
      const cancelled = yield* start("cancelled", false);
      yield* workflows.waitFor(open.runId, (run) => run.status === "waiting");
      yield* workflows.waitFor(paused.runId, (run) => run.status === "paused");
      yield* workflows.waitFor(cancelled.runId, (run) => run.status === "waiting");
      yield* workflows.cancel(cancelled.runId);
      const newer = yield* workflows.start(
        "deliver-issue",
        {},
        { idempotencyKey: "newer", version: 2 },
      );
      yield* workflows.waitFor(newer.runId, (run) => run.status === "waiting");
      return { open: open.runId, paused: paused.runId, newer: newer.runId };
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );

    // No file left, as on a server with only the built-ins.
    yield* fileSystem.remove(at("mine.ts"));
    yield* fileSystem.remove(at("hold.ts"));
    builtIn.push(
      workflow(
        "deliver-issue",
        {
          version: 1,
          payload: Schema.Struct({}),
          returns: Schema.String,
          onEnd: () => Effect.sync(() => ran.push("onEnd")),
        },
        () => Effect.sync(() => (ran.push("body"), "ours")),
      ),
    );
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const detailOf = (tag: string) =>
        `${tag} was started by a workflow file, and deliver-issue now ships with the server, so the run cannot be resumed.`;
      for (const [runId, tag] of [
        [before.open, "deliver-issue@1"],
        [before.paused, "deliver-issue@1"],
        [before.newer, "deliver-issue@2"],
      ] as const) {
        const { run } = yield* workflows.get(runId);
        assert.isNotNull(run.endedAt);
        assert.strictEqual(run.status, "stopped");
        assert.strictEqual(run.detail, detailOf(tag));
        // A version no built-in has is not registered at all, so resuming it says so.
        yield* Effect.exit(workflows.resume(runId));
        assert.include((yield* definitions.read).problem ?? "", detailOf(tag));
      }
      // Long enough for the paused-run and cleanup sweeps to have come due.
      yield* TestClock.adjust("1 day");
      yield* workflows.sweep;
      assert.deepStrictEqual(ran, []);
    }).pipe(Effect.provide(restarted(made)), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("#630/AC-3 #630/AC-4 other unfinished runs resume as before", () =>
  Effect.gen(function* () {
    const builtIn = [
      workflow(
        "deliver-issue",
        { version: 1, payload: Schema.Struct({}), returns: Schema.String },
        () => Effect.as(wait("go", { returns: Schema.String }), "ours"),
      ),
    ];
    const made = yield* setup({ builtIn });
    yield* made.fileSystem.writeFileString(made.at("mine.ts"), waiting("my-flow", "theirs"));
    const runs = yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const runIds: Array<string> = [];
      for (const name of ["my-flow", "deliver-issue"]) {
        const { runId } = yield* workflows.start(name, {}, { idempotencyKey: name });
        yield* workflows.waitFor(runId, (run) => run.status === "waiting");
        runIds.push(runId);
      }
      return runIds;
    }).pipe(
      Effect.provide(made.runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const results = [];
      for (const [index, runId] of runs.entries()) {
        yield* workflows.signal({ runId, wait: "go" }, "go on", { id: `s${index}` });
        results.push((yield* workflows.waitFor(runId, (run) => run.endedAt !== null)).result);
      }
      assert.deepStrictEqual(results, ["theirs", "ours"]);
    }).pipe(
      Effect.provide(restarted(made)),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const BUILT_IN_NAMES = [
  "build-frontend",
  "build-backend",
  "build-data",
  "develop-issue",
  "review-change",
];

it.effect("#656/AC-1 the definitions read lists the built-ins beside the user's files", () =>
  Effect.gen(function* () {
    const { runtime } = yield* setup({ builtIn: builtInWorkflows });
    yield* Effect.gen(function* () {
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const { builtIn, files } = yield* definitions.read;
      assert.deepStrictEqual(
        files.map((file) => file.name),
        ["hold.ts"],
      );
      assert.deepStrictEqual(
        builtIn?.map(({ name, version }) => [name, version]),
        BUILT_IN_NAMES.map((name) => [name, 1]),
      );
      const review = builtIn?.find(({ name }) => name === "review-change");
      const payload = review?.payload as { properties: object } | undefined;
      assert.hasAllKeys(payload?.properties, ["project", "base", "pullRequest"]);
    }).pipe(Effect.provide(runtime), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("#656/AC-2 every built-in has a graph with its steps", () =>
  Effect.gen(function* () {
    const { runtime } = yield* setup({ builtIn: builtInWorkflows });
    yield* Effect.gen(function* () {
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      for (const name of BUILT_IN_NAMES) {
        const graph = yield* definitions.graph(name, 1);
        assert.deepStrictEqual([graph.workflow, graph.version, graph.gaps], [name, 1, []]);
        assert.isNotEmpty(graph.entries, name);
        assert.isNotEmpty(
          graph.nodes.filter((node) => node.kind === "agent"),
          name,
        );
        assert.isNotEmpty(graph.edges, name);
        const ids = new Set(graph.nodes.map((node) => node.id));
        const groups = new Set(graph.groups.map((group) => group.id));
        for (const { from, to } of graph.edges) assert.isTrue(ids.has(from) && ids.has(to), name);
        for (const { group } of graph.nodes) {
          assert.isTrue(group === undefined || groups.has(group), name);
        }
      }
      const missing = yield* Effect.flip(definitions.graph("review-change", 2));
      assert.strictEqual(missing.message, "No workflow review-change@2 is registered.");
    }).pipe(Effect.provide(runtime), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("#656/AC-3 a built-in is neither saved over nor deleted", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup({ builtIn: builtInWorkflows });
    yield* Effect.gen(function* () {
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      // The name a built-in had before is still its own.
      for (const name of [...BUILT_IN_NAMES, "deliver-issue"]) {
        const saved = yield* definitions.save(`${name}.ts`, named(name));
        assert.isFalse(saved.changed, name);
        assert.include(saved.problems[0]?.message ?? "", "ships with the server");
        assert.isFalse(yield* fileSystem.exists(at(`${name}.ts`)), name);
        assert.isFalse((yield* definitions.remove(name)).changed, name);
        assert.isFalse((yield* definitions.remove(`${name}.ts`)).changed, name);
      }
      assert.deepStrictEqual(
        (yield* definitions.read).builtIn?.map(({ name }) => name),
        BUILT_IN_NAMES,
      );
    }).pipe(Effect.provide(runtime), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("#704/AC-1 the screen is given the built-in develop-issue as Desenvolver issue", () =>
  Effect.gen(function* () {
    const { runtime } = yield* setup({ builtIn: builtInWorkflows });
    yield* Effect.gen(function* () {
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const { builtIn } = yield* definitions.read;
      assert.deepStrictEqual(
        Object.fromEntries(builtIn?.map(({ name, label }) => [name, label]) ?? []),
        {
          "build-frontend": "Construir frontend",
          "build-backend": "Construir backend",
          "build-data": "Construir dados",
          "develop-issue": "Desenvolver issue",
          "review-change": "Revisar mudança",
        },
      );
    }).pipe(Effect.provide(runtime), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
