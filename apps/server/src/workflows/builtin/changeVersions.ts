// Two versions of one change, compared by git: whether a new head only moved onto its base.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export type Versions =
  /** The change's own code is the same: only its base moved. */
  | { readonly kind: "same" }
  /** New work, or nothing git could tell. */
  | { readonly kind: "other" };

class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  command: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
}) {}

// A fixed identity and date make the squashed commits the same on every run, and git asks nobody.
const environment = {
  GIT_AUTHOR_NAME: "ahrena",
  GIT_AUTHOR_EMAIL: "ahrena@localhost",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "ahrena",
  GIT_COMMITTER_EMAIL: "ahrena@localhost",
  GIT_COMMITTER_DATE: "@0 +0000",
  GIT_TERMINAL_PROMPT: "0",
};

const gitIn =
  (cwd: string) =>
  (...args: ReadonlyArray<string>): Effect.Effect<string, GitFailed> => {
    const command = args[0] ?? "";
    return Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make("git", [...args], {
          cwd,
          env: environment,
          extendEnv: true,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
        }),
      );
      const [stdout, exitCode] = yield* Effect.all(
        [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
        { concurrency: 2 },
      );
      if (exitCode !== 0) return yield* new GitFailed({ command, exitCode });
      return stdout.trim();
    }).pipe(
      Effect.scoped,
      Effect.timeout("60 seconds"),
      Effect.catchTags({
        PlatformError: () => Effect.fail(new GitFailed({ command, exitCode: null })),
        TimeoutError: () => Effect.fail(new GitFailed({ command, exitCode: null })),
      }),
      Effect.provide(NodeServices.layer),
    );
  };

/** The paths whose mode or blob differ between the two raw diffs. */
const pathsChanged = (before: string, after: string): ReadonlySet<string> => {
  const lines = (raw: string) => new Set(raw.split("\n").filter((line) => line !== ""));
  const [one, two] = [lines(before), lines(after)];
  const differing = [...one].filter((line) => !two.has(line));
  differing.push(...[...two].filter((line) => !one.has(line)));
  return new Set(differing.map((line) => line.slice(line.indexOf("\t") + 1)));
};

const versionsOf = Effect.fnUntraced(function* (
  worktreePath: string,
  base: string,
  previous: string,
  head: string,
) {
  const git = gitIn(worktreePath);
  // A head a force-push replaced may be missing from a fresh checkout.
  yield* git("cat-file", "-e", "--end-of-options", `${previous}^{commit}`).pipe(
    Effect.catchTags({
      GitFailed: () => git("fetch", "--quiet", "--no-tags", "--end-of-options", "origin", previous),
    }),
  );
  const before = yield* git("merge-base", "--end-of-options", previous, base);
  const after = yield* git("merge-base", "--end-of-options", head, base);
  // Each version squashed onto its own base, so a merge's resolution is in its patch too.
  const squash = (tip: string, onto: string) =>
    git(
      "commit-tree",
      "--no-gpg-sign",
      "-p",
      onto,
      "-m",
      "change",
      "--end-of-options",
      `${tip}^{tree}`,
    );
  const [one, two] = [yield* squash(previous, before), yield* squash(head, after)];
  // Blob ids and modes decide `same`: a text diff prints nothing for a binary or `-diff` path,
  // and a submodule `.gitmodules` ignores still counts.
  const raw = (from: string, to: string) =>
    git(
      "diff",
      "--raw",
      "--no-renames",
      "--no-abbrev",
      "--ignore-submodules=none",
      "--end-of-options",
      from,
      to,
    );
  const changed = pathsChanged(yield* raw(before, one), yield* raw(after, two));
  return changed.size === 0
    ? ({ kind: "same" } satisfies Versions)
    : ({ kind: "other" } satisfies Versions);
});

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// A branch name or a sha: never an option, a range or a revision expression.
const REF = /^(?!.*\.\.)[A-Za-z0-9_][\w./-]*$/;

/**
 * Compare the change at `previous` with the change at `head`, each from where it leaves `base`.
 * A git failure, or a revision that is not a commit id or a plain ref, is `other`: the head is
 * then reviewed as any new one.
 */
export const compareVersions = (
  worktreePath: string,
  base: string,
  previous: string,
  head: string,
): Effect.Effect<Versions> =>
  !REF.test(base) || !COMMIT.test(previous) || !COMMIT.test(head)
    ? Effect.succeed({ kind: "other" } satisfies Versions)
    : versionsOf(worktreePath, base, previous, head).pipe(
        Effect.catchTags({
          GitFailed: ({ command, exitCode }) =>
            Effect.as(
              Effect.logWarning("Could not compare two versions of a change", {
                command,
                exitCode,
              }),
              { kind: "other" } satisfies Versions,
            ),
        }),
      );
