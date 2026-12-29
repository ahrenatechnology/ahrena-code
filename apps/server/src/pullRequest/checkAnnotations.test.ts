import { assert, expect, it } from "@effect/vitest";
import type { PullRequestCheck, PullRequestCheckAnnotation } from "@t3tools/contracts";
import type {
  ProviderAnnotationsPage,
  ProviderCommitAnnotations,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";

import { annotateChecks, readAnnotationsPage } from "./checkAnnotations.ts";

const annotation = (
  checkName: string,
  level: PullRequestCheckAnnotation["level"],
  line = 1,
  appName: string | null = "GitHub Actions",
): PullRequestCheckAnnotation => ({
  path: "src/a.ts",
  startLine: line,
  endLine: line,
  level,
  message: `${checkName} ${level} ${line}`,
  title: null,
  checkName,
  appName,
});

const commit = (
  sha: string,
  annotations: ReadonlyArray<PullRequestCheckAnnotation>,
  truncated = false,
): ProviderCommitAnnotations => ({ sha, annotations, truncated });

const check = (name: string): PullRequestCheck => ({
  name,
  status: "failure",
  description: null,
  url: null,
});

it("#951/AC-1 attaches each check's annotations, capped with a count when cut", () => {
  const head = commit("a", [
    annotation("lint", "failure", 1),
    annotation("lint", "warning", 2),
    annotation("lint", "notice", 3),
    annotation("test", "failure", 4),
  ]);

  const checks = annotateChecks([check("lint"), check("test"), check("build")], head, 2);

  expect(checks[0]).toMatchObject({
    name: "lint",
    annotations: [annotation("lint", "failure", 1), annotation("lint", "warning", 2)],
    annotationsTotal: 3,
  });
  expect(checks[1]).toEqual({ ...check("test"), annotations: [annotation("test", "failure", 4)] });
  assert.deepStrictEqual(checks[2], check("build"));
});

const pages = (
  ...all: ReadonlyArray<ProviderAnnotationsPage>
): ((after: string | null) => Effect.Effect<ProviderAnnotationsPage>) => {
  return (after) => Effect.succeed(all[after === null ? 0 : Number(after)]!);
};

it.effect("#951/AC-5 filters annotations by level and check or app name", () =>
  Effect.gen(function* () {
    const read = pages({
      commits: [
        commit("a", [
          annotation("lint", "failure"),
          annotation("lint", "notice"),
          annotation("test", "failure"),
          annotation("scan", "warning", 1, "Datadog"),
        ]),
      ],
      endCursor: null,
    });

    const byLevel = yield* readAnnotationsPage({
      start: { after: null, skip: 0 },
      filters: { levels: ["failure"] },
      maxAnnotations: 50,
      maxPages: 3,
      read,
    });
    const byCheck = yield* readAnnotationsPage({
      start: { after: null, skip: 0 },
      filters: { levels: ["failure", "warning", "notice"], check: "LINT" },
      maxAnnotations: 50,
      maxPages: 3,
      read,
    });
    const byApp = yield* readAnnotationsPage({
      start: { after: null, skip: 0 },
      filters: { levels: ["warning"], check: "datadog" },
      maxAnnotations: 50,
      maxPages: 3,
      read,
    });

    expect(byLevel.annotations.map((item) => item.checkName)).toEqual(["lint", "test"]);
    expect(byCheck.annotations.map((item) => item.level)).toEqual(["failure", "notice"]);
    expect(byApp.annotations.map((item) => item.checkName)).toEqual(["scan"]);
    expect(byLevel.annotations[0]).toMatchObject({ commitSha: "a" });
    assert.strictEqual(byLevel.next, null);
  }),
);

it.effect("#951/AC-5 pages across host pages and within one under the cap", () =>
  Effect.gen(function* () {
    const read = pages(
      {
        commits: [
          commit("a", [annotation("lint", "failure", 1), annotation("lint", "failure", 2)]),
        ],
        endCursor: "1",
      },
      {
        commits: [commit("b", [annotation("lint", "failure", 3)], true)],
        endCursor: null,
      },
    );
    const filters = { levels: ["failure" as const] };

    const first = yield* readAnnotationsPage({
      start: { after: null, skip: 0 },
      filters,
      maxAnnotations: 1,
      maxPages: 3,
      read,
    });
    const second = yield* readAnnotationsPage({
      start: first.next!,
      filters,
      maxAnnotations: 5,
      maxPages: 3,
      read,
    });

    expect(first.annotations.map((item) => item.startLine)).toEqual([1]);
    expect(first.next).toEqual({ after: null, skip: 1 });
    expect(second.annotations.map((item) => item.startLine)).toEqual([2, 3]);
    assert.strictEqual(second.next, null);
    expect(second.truncatedCommits).toEqual(["b"]);
  }),
);

it.effect("#951/AC-5 answers an empty page when nothing is annotated", () =>
  Effect.gen(function* () {
    const page = yield* readAnnotationsPage({
      start: { after: null, skip: 0 },
      filters: { levels: ["failure", "warning", "notice"] },
      maxAnnotations: 50,
      maxPages: 3,
      read: pages({ commits: [commit("a", [])], endCursor: null }),
    });

    expect(page).toEqual({ annotations: [], truncatedCommits: [], next: null });
  }),
);
