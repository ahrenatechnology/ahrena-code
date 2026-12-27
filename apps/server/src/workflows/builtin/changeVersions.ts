// Two versions of one change, compared by git: whether a new head only moved onto its base.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const run = promisify(execFile);

/** An interdiff larger than this is no narrower than the change: it is reviewed whole. */
const MAX_INTERDIFF = 60_000;

export type Versions =
  /** The change's own code is the same: only its base moved. */
  | { readonly kind: "same" }
  /** The same commits on a moved base, with code changed by resolving the move. */
  | { readonly kind: "resolved"; readonly interdiff: string }
  /** New work, or nothing git could tell. */
  | { readonly kind: "other" };

class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  command: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
}) {}

// A fixed identity and date make the squashed commits the same on every run, and git asks nobody.
const environment = {
  ...process.env,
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
  (...args: ReadonlyArray<string>): Effect.Effect<string, GitFailed> =>
    Effect.tryPromise({
      try: (signal) =>
        run("git", [...args], {
          cwd,
          env: environment,
          signal,
          timeout: 60_000,
          maxBuffer: 16 * 1024 * 1024,
          encoding: "utf8",
        }),
      catch: (cause) =>
        new GitFailed({
          command: args[0] ?? "",
          exitCode:
            typeof cause === "object" && cause !== null && "code" in cause
              ? typeof cause.code === "number"
                ? cause.code
                : null
              : null,
        }),
    }).pipe(Effect.map(({ stdout }) => stdout.trim()));

/** The marks `git range-diff` gives each pair of commits: `=`, `!`, `<` or `>`. */
const marksOf = (rangeDiff: string): ReadonlyArray<string> =>
  rangeDiff
    .split("\n")
    .flatMap((line) => /^\s*(?:\d+|-+):\s+(?:[0-9a-f]+|-+)\s+([=!<>])\s/.exec(line)?.[1] ?? []);

const versionsOf = Effect.fnUntraced(function* (
  worktreePath: string,
  base: string,
  previous: string,
  head: string,
) {
  const git = gitIn(worktreePath);
  // A head a force-push replaced may be missing from a fresh checkout.
  yield* git("cat-file", "-e", `${previous}^{commit}`).pipe(
    Effect.catchTags({ GitFailed: () => git("fetch", "--quiet", "--no-tags", "origin", previous) }),
  );
  const before = yield* git("merge-base", previous, base);
  const after = yield* git("merge-base", head, base);
  // Each version squashed onto its own base, so a merge's resolution is in its patch too.
  const squash = (tip: string, onto: string) =>
    git("commit-tree", "--no-gpg-sign", "-p", onto, "-m", "change", `${tip}^{tree}`);
  const interdiff = yield* git(
    "range-diff",
    "--no-color",
    "--creation-factor=100",
    `${before}..${yield* squash(previous, before)}`,
    `${after}..${yield* squash(head, after)}`,
  );
  const marks = marksOf(interdiff);
  if (marks.length === 1 && marks[0] === "=") return { kind: "same" } satisfies Versions;
  const count = (range: string) => git("rev-list", "--count", "--no-merges", range);
  const sameCommits = (yield* count(`${before}..${previous}`)) === (yield* count(`${after}..${head}`));
  const resolvedOnly =
    before !== after && sameCommits && marks.includes("!") && interdiff.length <= MAX_INTERDIFF;
  return resolvedOnly
    ? ({ kind: "resolved", interdiff } satisfies Versions)
    : ({ kind: "other" } satisfies Versions);
});

/**
 * Compare the change at `previous` with the change at `head`, each from where it leaves `base`.
 * A git failure is `other`: the head is then reviewed as any new one.
 */
export const compareVersions = (
  worktreePath: string,
  base: string,
  previous: string,
  head: string,
): Effect.Effect<Versions> =>
  versionsOf(worktreePath, base, previous, head).pipe(
    Effect.catchTags({
      GitFailed: ({ command, exitCode }) =>
        Effect.as(
          Effect.logWarning("Could not compare two versions of a change", { command, exitCode }),
          { kind: "other" } satisfies Versions,
        ),
    }),
  );
