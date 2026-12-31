const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

// Loaded per test, so a missing script fails each criterion on its own.
const sync = () => require("./barte-fork-sync.cjs");

const WORKFLOW = join(__dirname, "..", "workflows", "barte-fork-sync.yml");
const workflow = () => readFileSync(WORKFLOW, "utf8");
const TOKEN = "ghs_fixtureTokenThatMustNeverBePrinted0123";
const TOKEN_BASE64 = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");

function jobs(text) {
  const body = text.split(/^jobs:\n/m)[1] ?? "";
  const found = {};
  for (const block of body.split(/^(?=  [\w-]+:\n)/m)) {
    const name = /^  ([\w-]+):\n/.exec(block)?.[1];
    if (name) found[name] = block;
  }
  return found;
}

const steps = (block) => block.split(/^ {4,6}- /m).slice(1);

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.error ?? result.stderr}`);
  return result.stdout.trim();
}

function commit(repository, subject) {
  writeFileSync(join(repository, `${subject.replaceAll(" ", "-")}.txt`), `${subject}\n`);
  git(repository, "add", "-A");
  git(repository, "commit", "-q", "-m", subject);
  return git(repository, "rev-parse", "HEAD");
}

// A bare upstream and a bare fork that start level, each with a clone to commit through.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "barte-fork-sync-"));
  const upstream = join(root, "upstream.git");
  const fork = join(root, "fork.git");
  const upstreamWork = join(root, "upstream-work");
  const forkWork = join(root, "fork-work");
  git(root, "init", "-q", "--bare", "-b", "main", upstream);
  git(root, "init", "-q", "-b", "main", upstreamWork);
  git(upstreamWork, "config", "user.name", "Fixture");
  git(upstreamWork, "config", "user.email", "fixture@example.invalid");
  const base = commit(upstreamWork, "base");
  git(upstreamWork, "remote", "add", "origin", upstream);
  git(upstreamWork, "push", "-q", "origin", "main");
  git(root, "clone", "-q", "--bare", upstream, fork);
  git(root, "clone", "-q", fork, forkWork);
  git(forkWork, "config", "user.name", "Fixture");
  git(forkWork, "config", "user.email", "fixture@example.invalid");
  const advanceUpstream = (subject) => {
    const sha = commit(upstreamWork, subject);
    git(upstreamWork, "push", "-q", "origin", "main");
    return sha;
  };
  const advanceFork = (subject) => {
    const sha = commit(forkWork, subject);
    git(forkWork, "push", "-q", "origin", "main");
    return sha;
  };
  const forkMain = () => git(fork, "rev-parse", "refs/heads/main");
  return { root, upstream, fork, base, advanceUpstream, advanceFork, forkMain };
}

function run(repositories, extra = {}) {
  const lines = [];
  const options = {
    upstreamUrl: repositories.upstream,
    forkUrl: repositories.fork,
    log: (line) => lines.push(line),
    ...extra,
  };
  let error;
  let result;
  try {
    result = sync().syncFork(options);
  } catch (caught) {
    error = caught;
    lines.push(String(caught.message));
  }
  return { result, error, output: lines.join("\n") };
}

test("a fork that is behind and carries nothing of its own ends at upstream's main", (t) => {
  const repositories = fixture();
  t.after(() => rmSync(repositories.root, { recursive: true, force: true }));
  repositories.advanceUpstream("first");
  const head = repositories.advanceUpstream("second");

  const { error, output } = run(repositories);

  assert.equal(error, undefined);
  assert.equal(repositories.forkMain(), head);
  assert.match(output, new RegExp(`brought 2 commit\\(s\\): ${repositories.base}\\.\\.${head}`));
});

test("a fork with a commit upstream lacks fails, names it and is left unchanged", (t) => {
  const repositories = fixture();
  t.after(() => rmSync(repositories.root, { recursive: true, force: true }));
  const own = repositories.advanceFork("fork only");
  repositories.advanceUpstream("first");

  const { error, output } = run(repositories);

  assert.ok(error, "the sync fails");
  assert.match(output, new RegExp(`${own} fork only`));
  assert.match(output, /carries 1 commit\(s\) this repository does not have/);
  assert.match(output, /nothing was changed/);
  assert.equal(repositories.forkMain(), own);
});

test("a fork that is already level succeeds and says there is nothing to bring", (t) => {
  const repositories = fixture();
  t.after(() => rmSync(repositories.root, { recursive: true, force: true }));

  const { error, output } = run(repositories);

  assert.equal(error, undefined);
  assert.match(
    output,
    new RegExp(`nothing to bring: fork main is already at ${repositories.base}`),
  );
  assert.equal(repositories.forkMain(), repositories.base);
});

test("the token reaches git through the environment only and is never printed on success", (t) => {
  const repositories = fixture();
  t.after(() => rmSync(repositories.root, { recursive: true, force: true }));
  const head = repositories.advanceUpstream("first");
  const gitEnv = sync().authEnv(TOKEN);

  assert.equal(gitEnv.GIT_CONFIG_KEY_0, "http.https://github.com/.extraheader");
  assert.equal(gitEnv.GIT_CONFIG_VALUE_0, `AUTHORIZATION: basic ${TOKEN_BASE64}`);
  const { error, output } = run(repositories, { gitEnv, token: TOKEN });

  assert.equal(error, undefined);
  assert.equal(repositories.forkMain(), head);
  assert.ok(!output.includes(TOKEN) && !output.includes(TOKEN_BASE64), "the token is not printed");
});

test("a rejected push fails with git's words and leaves the fork unchanged", (t) => {
  const repositories = fixture();
  t.after(() => rmSync(repositories.root, { recursive: true, force: true }));
  repositories.advanceUpstream("first");
  git(repositories.fork, "config", "receive.maxInputSize", "1");

  const { error, output } = run(repositories);

  assert.ok(error, "the sync fails");
  assert.match(output, /git push failed: .*\S/s);
  assert.equal(repositories.forkMain(), repositories.base);
});

test("the token is scrubbed from what git says when it fails", (t) => {
  const repositories = fixture();
  t.after(() => rmSync(repositories.root, { recursive: true, force: true }));
  repositories.advanceUpstream("first");
  // git quotes a bad numeric setting back, which stands in for any stderr that echoes the header.
  const gitEnv = {
    ...sync().authEnv(TOKEN),
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_1: "core.compression",
    GIT_CONFIG_VALUE_1: `${TOKEN} ${TOKEN_BASE64}`,
  };

  const { error, output } = run(repositories, { gitEnv, token: TOKEN });

  assert.ok(error, "the sync fails");
  assert.match(output, /\*\*\* \*\*\*/);
  assert.ok(!output.includes(TOKEN) && !output.includes(TOKEN_BASE64), "the token is not printed");
  assert.equal(repositories.forkMain(), repositories.base);
});

test("the script never forces a push or merges", () => {
  const source = readFileSync(join(__dirname, "barte-fork-sync.cjs"), "utf8");
  assert.doesNotMatch(source, /--force|"-f"|"merge"|`\+|"\+/);
});

test("every job of the workflow runs in the Barte fork only", () => {
  const found = Object.entries(jobs(workflow()));
  assert.ok(found.length > 0);
  for (const [name, block] of found) {
    assert.match(
      block,
      /^ {4}if: github\.repository == 'barte-ai-services\/ahrena-code'$/m,
      `${name} is guarded`,
    );
    assert.match(block, /^ {4}timeout-minutes: \d+$/m, `${name} has a timeout`);
  }
});

test("the workflow runs three times a day and by hand, one run at a time", () => {
  const text = workflow();
  assert.deepEqual(text.match(/cron: .*/g), ['cron: "7 9,15,21 * * *"']);
  assert.match(text, /^ {2}workflow_dispatch:/m);
  assert.match(text, /^concurrency:\n {2}group: barte-fork-sync\n {2}cancel-in-progress: false$/m);
});

test("GITHUB_TOKEN can only read, and the App token asks for contents and workflows write alone", () => {
  const text = workflow();
  assert.deepEqual(text.match(/^ *permissions:\n(?: +[\w-]+: \w+\n)+/gm), [
    "permissions:\n  contents: read\n",
    "    permissions:\n      contents: read\n",
  ]);
  for (const uses of text.match(/uses: .*/g)) {
    assert.match(uses, /^uses: [\w./-]+@[0-9a-f]{40} # v\d/, `${uses} is pinned by sha`);
  }
  const all = Object.values(jobs(text)).flatMap(steps);
  const mint = all.filter((step) => step.includes("create-github-app-token"));
  assert.equal(mint.length, 1);
  assert.deepEqual(mint[0].match(/permission-[\w-]+: \w+/g), [
    "permission-contents: write",
    "permission-workflows: write",
  ]);
  assert.doesNotMatch(mint[0], /^ +(?:owner|repositories):/m);
  assert.match(mint[0], /app-id: \$\{\{ vars\.BARTE_FORK_SYNC_APP_ID \}\}/);
  assert.match(mint[0], /private-key: \$\{\{ secrets\.BARTE_FORK_SYNC_APP_PRIVATE_KEY \}\}/);
});

test("the token goes to the sync step alone, which installs nothing", () => {
  const all = Object.values(jobs(workflow())).flatMap(steps);
  const holders = all.filter((step) => step.includes("steps.app_token.outputs.token"));
  assert.equal(holders.length, 1);
  assert.match(holders[0], /run: node \.github\/scripts\/barte-fork-sync\.cjs$/m);
  assert.match(holders[0], /FORK_TOKEN: \$\{\{ steps\.app_token\.outputs\.token \}\}/);
  assert.match(holders[0], /FORK_REPOSITORY: \$\{\{ github\.repository \}\}/);
  assert.match(holders[0], /UPSTREAM_REPOSITORY: ahrenatechnology\/ahrena-code$/m);
  assert.doesNotMatch(workflow(), /setup-ci-deps|setup-vp@|\b(?:vp|pnpm|npm|npx) /);
  const checkout = all.find((step) => step.includes("actions/checkout@"));
  assert.match(checkout, /persist-credentials: false/);
});
