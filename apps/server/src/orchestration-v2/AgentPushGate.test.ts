// oxlint-disable effecttsgo/node-builtin-import -- Drives real git and the real hook scripts.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as ServerConfig from "../config.ts";
import { codexThreadRuntimeParams } from "./Adapters/CodexAdapter.ts";
import * as AgentPushGate from "./AgentPushGate.ts";

const BIN = NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url));
const CHECK = "sh ./check.sh";

const layerGate = AgentPushGate.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "push-gate-" })),
  Layer.provide(Layer.succeed(HostProcess.Arguments, [process.execPath, BIN])),
  Layer.provideMerge(NodeServices.layer),
);

const run = (cwd: string, env: NodeJS.ProcessEnv, command: string, input = "") => {
  const result = NodeChildProcess.spawnSync("sh", ["-c", command], {
    cwd,
    env,
    input,
    encoding: "utf8",
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
};

const plain = (variables: Readonly<Record<string, Redacted.Redacted<string>>>) =>
  Object.fromEntries(
    Object.entries(variables).map(([name, value]) => [name, Redacted.value(value)]),
  );

/** A repository with a bare remote; its check passes once the untracked `ok` exists. */
const makeRepository = Effect.fn("makeRepository")(function* (declares: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "push-gate-repo-" });
  const repo = path.join(root, "repo");
  yield* fs.makeDirectory(path.join(repo, ".hooks"), { recursive: true });
  yield* fs.writeFileString(
    path.join(repo, "AGENTS.md"),
    declares ? `Before you push, run \`${CHECK}\`.\n` : "Run the tests.\n",
  );
  // Records every run.
  yield* fs.writeFileString(path.join(repo, "check.sh"), "echo run >> ../checks\ntest -f ok\n");
  for (const name of ["pre-commit", "pre-push"]) {
    const hook = path.join(repo, ".hooks", name);
    yield* fs.writeFileString(hook, `#!/bin/sh\necho ${name} >> ../own-hooks\n`);
    yield* fs.chmod(hook, 0o755);
  }
  const setup = run(
    root,
    process.env,
    "git init -q --bare remote.git && cd repo && git init -q && git config user.email t@t && " +
      "git config user.name t && git config core.hooksPath .hooks && git add -A && " +
      "git commit -qm one && git remote add origin ../remote.git",
  );
  assert.strictEqual(setup.code, 0, setup.err);
  const read = (file: string) =>
    fs.readFileString(path.join(root, file)).pipe(
      Effect.map((text) => text.trim().split("\n")),
      Effect.orElseSucceed((): Array<string> => []),
    );
  return { root, repo, read };
});

const gatedEnvironment = Effect.fn("gatedEnvironment")(function* (cwd: string) {
  const gate = yield* AgentPushGate.AgentPushGate;
  return { ...process.env, ...plain(yield* gate.forCheckout(cwd, process.env)) };
});

describe("declaredPrePushCheck", () => {
  it("#835/AC-2 reads the command AGENTS.md says to run before a push", () => {
    for (const [text, check] of [
      [
        "- Before you push, run `vp run check:changed`. **Do not** run all.",
        "vp run check:changed",
      ],
      ["Before pushing, run `make check`.", "make check"],
      ["**Before you push**, run `npm test`", "npm test"],
      ["Run `just check` before pushing.", "just check"],
    ] as const) {
      assert.strictEqual(AgentPushGate.declaredPrePushCheck(text), check);
    }
  });

  it("#835/AC-2 finds none where no pre-push command is declared", () => {
    for (const text of [
      "Run `vp test` while you work.",
      "Do not run `vp run -r test` before you push.",
      "Before you push, think about `main`.",
    ]) {
      assert.isNull(AgentPushGate.declaredPrePushCheck(text));
    }
  });
});

it.layer(layerGate)("AgentPushGate with real git", (it) => {
  it.effect("#835/AC-1 refuses a push until the check passed on that HEAD", () =>
    Effect.gen(function* () {
      const { repo, read } = yield* makeRepository(true);
      const env = yield* gatedEnvironment(repo);

      const refused = run(repo, env, "git push origin HEAD:main");
      assert.notStrictEqual(refused.code, 0);
      assert.include(refused.err, "Ahrena Code refused this push");
      assert.include(refused.err, `Run \`${CHECK}\``);

      run(repo, env, "touch ok");
      const pushed = run(repo, env, "git push origin HEAD:main");
      assert.strictEqual(pushed.code, 0, pushed.err);
      run(repo, env, "rm ok");
      const again = run(repo, env, "git push origin HEAD:other");
      assert.strictEqual(again.code, 0, again.err);
      assert.lengthOf(yield* read("checks"), 2);
      // The repository's own hooks: its setup commit, then each push that passed the gate.
      assert.deepStrictEqual(yield* read("own-hooks"), ["pre-commit", "pre-push", "pre-push"]);
    }),
  );

  it.effect("#835/AC-1 refuses a dirty tree and a commit that is not HEAD, not a deletion", () =>
    Effect.gen(function* () {
      const { repo } = yield* makeRepository(true);
      const env = yield* gatedEnvironment(repo);
      run(repo, env, "touch ok && git push -q origin HEAD:main HEAD:gone");

      run(repo, env, "echo '# x' >> check.sh");
      assert.include(run(repo, env, "git push origin HEAD:dirty").err, "uncommitted changes");
      run(repo, env, "git commit -qam two");
      assert.include(
        run(repo, env, "git push origin HEAD~1:refs/heads/old").err,
        "not the checked-out HEAD",
      );
      const deleted = run(repo, env, "git push origin :gone");
      assert.strictEqual(deleted.code, 0, deleted.err);
    }),
  );

  it.effect("#835/AC-4 holds when the repository's core.hooksPath is changed", () =>
    Effect.gen(function* () {
      const { repo, read } = yield* makeRepository(true);
      const env = yield* gatedEnvironment(repo);
      run(repo, env, "git commit -q --allow-empty -m two");
      // The setup commit and this one, made under the gate.
      assert.deepStrictEqual(yield* read("own-hooks"), ["pre-commit", "pre-commit"]);

      const refused = run(
        repo,
        env,
        "git config core.hooksPath /dev/null && git push origin HEAD:x",
      );
      assert.notStrictEqual(refused.code, 0);
      assert.include(refused.err, CHECK);
    }),
  );

  it.effect("#835/AC-2 leaves another repository's push alone", () =>
    Effect.gen(function* () {
      const gated = yield* makeRepository(true);
      const other = yield* makeRepository(true);
      const env = yield* gatedEnvironment(gated.repo);
      const pushed = run(other.repo, env, "git push origin HEAD:main");
      assert.strictEqual(pushed.code, 0, pushed.err);
      assert.deepStrictEqual(yield* other.read("checks"), []);
    }),
  );

  it.effect("#835/AC-2 does not gate a repository that declares no check, and logs it", () =>
    Effect.gen(function* () {
      const messages: Array<string> = [];
      const { repo } = yield* makeRepository(false);
      const gate = yield* AgentPushGate.AgentPushGate;
      const variables = yield* gate
        .forCheckout(repo, process.env)
        .pipe(
          Effect.provide(
            Logger.layer([Logger.make(({ message }) => void messages.push(String(message)))]),
          ),
        );
      assert.deepStrictEqual(Object.keys(variables), ["AHRENA_PROTECTED_GUARD"]);
      assert.isTrue(messages.some((message) => message.includes("not gated")));
    }),
  );

  it.effect("#835/AC-3 Codex: a full-access thread gets the env and a trusted hook", () =>
    Effect.gen(function* () {
      const { repo } = yield* makeRepository(true);
      const gate = yield* AgentPushGate.AgentPushGate;
      const environment = yield* gate.forCheckout(repo, process.env);
      const { config } = codexThreadRuntimeParams({
        threadId: ThreadId.make("thread-push-gate"),
        mcpSession: undefined,
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: repo,
          environment,
        },
        backgroundCompaction: false,
        lateBackgroundCompaction: false,
      });
      assert.property(config, "shell_environment_policy.set.GIT_CONFIG_COUNT");
      assert.strictEqual(config["features.hooks"], true);
      const groups = config["hooks.PreToolUse"] as ReadonlyArray<{
        readonly matcher: string;
        readonly hooks: ReadonlyArray<{ readonly command: string }>;
      }>;
      assert.strictEqual(groups[0]!.matcher, "^Bash$");
      assert.match(
        JSON.stringify(config["hooks.state"]),
        /pre_tool_use:0:0":\{"trusted_hash":"sha256:[0-9a-f]{64}"/,
      );

      // Run the hook as Codex does: the call on stdin, the verdict on stdout.
      const hook = (command: string) =>
        run(
          repo,
          process.env,
          groups[0]!.hooks[0]!.command,
          JSON.stringify({ tool_input: { command } }),
        );
      const denied = hook("git -c core.hooksPath=/dev/null push");
      assert.strictEqual(denied.code, 0, denied.err);
      assert.include(denied.out, '"permissionDecision":"deny"');
      assert.include(denied.out, CHECK);
    }),
  );
});
