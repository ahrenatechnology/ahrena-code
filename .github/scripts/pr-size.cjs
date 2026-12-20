// Privileged callers load this file from the default branch, never from a PR checkout.
const { execFileSync } = require("node:child_process");
const { MARKER, countTestDelta, render } = require("./test-delta.cjs");
const LABELS = [
  ["size:XS", "0e8a16", 10],
  ["size:S", "5ebd3e", 30],
  ["size:M", "fbca04", 100],
  ["size:L", "fe7d37", 500],
  ["size:XL", "d93f0b", 1000],
  ["size:XXL", "b60205", Infinity],
];
const TEST_EXCLUDES = [
  ":(glob,exclude)**/__tests__/**",
  ":(glob,exclude)**/test/**",
  ":(glob,exclude)**/tests/**",
  ":(glob,exclude)apps/server/benchmarks/**",
  ":(glob,exclude)apps/server/replays/**",
  ":(glob,exclude)apps/server/testkit/**",
  ":(glob,exclude)**/*.test.*",
  ":(glob,exclude)**/*.spec.*",
  ":(glob,exclude)**/*.browser.*",
  ":(glob,exclude)**/*.integration.*",
];
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const lines = (text) =>
  text.split("\n").reduce((sum, line) => {
    const [a, d] = line.split("\t");
    return sum + (Number.parseInt(a, 10) || 0) + (Number.parseInt(d, 10) || 0);
  }, 0);

function measure(pr) {
  if (
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    ![pr.base.sha, pr.head.sha].every((sha) => /^[a-f0-9]{40}$/.test(sha))
  ) {
    throw new Error("Invalid PR identity");
  }
  // Fetch objects only. Never checkout the PR, run its code, or use its git attributes/helpers.
  git("fetch", "--no-tags", "origin", pr.base.sha, pr.head.sha);
  const range = `${pr.base.sha}...${pr.head.sha}`;
  const diff = [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--numstat",
    "--ignore-all-space",
    "--ignore-blank-lines",
    range,
  ];
  const total = lines(git(...diff));
  const nonTest = lines(git(...diff, "--", ".", ...TEST_EXCLUDES));
  const effective = nonTest === 0 ? total : nonTest;
  return {
    total,
    nonTest,
    effective,
    label: LABELS.find(([, , limit]) => effective < limit)[0],
    comment: render(countTestDelta(git("diff", "--no-ext-diff", "--no-textconv", "-U0", range))),
  };
}

async function report({ context, core }) {
  const pr = context.payload.pull_request;
  const result = measure(pr);
  await core.summary
    .addHeading("PR size")
    .addRaw(
      `PR #${pr.number}: **${result.label}** — ${result.effective} effective changed lines ` +
        `(${result.total} total, ${result.total - result.nonTest} test lines).\n\n` +
        `Head: \`${pr.head.sha}\`. Test lines are excluded in mixed PRs.\n\n` +
        (result.comment ?? ""),
    )
    .write();
  core.info(`${result.label}: ${result.effective} effective changed lines`);
}

function eligibleRun(run, repository) {
  return (
    run?.event === "pull_request" &&
    run.conclusion === "success" &&
    run.path === ".github/workflows/pr-size-check.yml" &&
    run.repository?.full_name === repository &&
    /^[a-f0-9]{40}$/.test(run.head_sha)
  );
}

async function publish({ github, context, core }) {
  const repository = `${context.repo.owner}/${context.repo.repo}`;
  const run = (
    await github.rest.actions.getWorkflowRun({
      ...context.repo,
      run_id: context.payload.workflow_run.id,
    })
  ).data;
  if (!eligibleRun(run, repository)) {
    core.info("Ignoring an unrelated or unsuccessful run.");
    return;
  }
  // Do not trust artifacts or executable files produced by the unprivileged workflow.
  const candidates = await github.paginate(github.rest.repos.listPullRequestsAssociatedWithCommit, {
    ...context.repo,
    commit_sha: run.head_sha,
    per_page: 100,
  });
  for (const candidate of candidates) {
    const params = { ...context.repo, pull_number: candidate.number };
    const pr = (await github.rest.pulls.get(params)).data;
    if (
      pr.state !== "open" ||
      pr.base.repo.full_name !== repository ||
      pr.head.sha !== run.head_sha
    )
      continue;
    const result = measure(pr);
    const current = (await github.rest.pulls.get(params)).data;
    if (
      current.state !== "open" ||
      current.head.sha !== pr.head.sha ||
      current.base.sha !== pr.base.sha
    ) {
      core.info(`PR #${pr.number} changed during measurement; no metadata written.`);
      continue;
    }
    const issue = { ...context.repo, issue_number: pr.number };
    const [name, color] = LABELS.find(([label]) => label === result.label);
    try {
      await github.rest.issues.getLabel({ ...context.repo, name });
    } catch (error) {
      if (error.status !== 404) throw error;
      try {
        await github.rest.issues.createLabel({ ...context.repo, name, color });
      } catch (createError) {
        if (createError.status !== 422) throw createError;
      }
    }
    for (const label of current.labels) {
      if (label.name !== name && LABELS.some(([managed]) => managed === label.name)) {
        await github.rest.issues.removeLabel({ ...issue, name: label.name }).catch((error) => {
          if (error.status !== 404) throw error;
        });
      }
    }
    if (!current.labels.some((label) => label.name === name)) {
      await github.rest.issues.addLabels({ ...issue, labels: [name] });
    }
    const comments = await github.paginate(github.rest.issues.listComments, {
      ...issue,
      per_page: 100,
    });
    const existing = comments.find(
      (comment) =>
        comment.user?.login === "github-actions[bot]" && comment.body?.startsWith(MARKER),
    );
    if (result.comment && existing && existing.body !== result.comment) {
      await github.rest.issues.updateComment({
        ...context.repo,
        comment_id: existing.id,
        body: result.comment,
      });
    } else if (result.comment && !existing) {
      await github.rest.issues.createComment({ ...issue, body: result.comment });
    } else if (!result.comment && existing) {
      await github.rest.issues.deleteComment({ ...context.repo, comment_id: existing.id });
    }
    core.info(`PR #${pr.number} at ${pr.head.sha}: ${name}`);
  }
}
module.exports = { report, publish, eligibleRun, measure };
