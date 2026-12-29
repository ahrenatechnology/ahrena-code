const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

// Loaded per test, so a missing script fails each criterion on its own.
const pin = () => require("./framework-pin-update.cjs");

const WORKFLOW = join(__dirname, "..", "workflows", "framework-pin-update.yml");
const workflow = () => readFileSync(WORKFLOW, "utf8");
const AGENTS_TS = "packages/contracts/src/frameworkAgents.ts";
const BRANCH = "chore/framework-pin-update";
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const NEWER = "3".repeat(40);
const BOT = {
  name: "eunomya-by-ahrena[bot]",
  email: "1+eunomya-by-ahrena[bot]@users.noreply.github.com",
};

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
const runsProjectCode = (block) =>
  /setup-vp@|setup-ci-deps|eas-local-build|expo-github-action|\b(?:vp|pnpm|npm|npx|eas|python3) /.test(
    block,
  );

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.error ?? result.stderr}`);
  return result.stdout.trim();
}

function write(root, path, text) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

const agentsTs = (revision) => `export const FRAMEWORK_REVISION = "${revision}";\n`;

// A bare origin whose main pins OLD, and a clone of it the regeneration ran in.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "framework-pin-update-"));
  const origin = join(root, "origin.git");
  const code = join(root, "code");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", code);
  git(code, "config", "user.name", "Fixture");
  git(code, "config", "user.email", "fixture@example.invalid");
  write(code, AGENTS_TS, agentsTs(OLD));
  write(code, "apps/server/src/ahrena/frameworkBundle.ts", "bundled old\n");
  write(code, "README.md", "readme\n");
  git(code, "add", "-A");
  git(code, "commit", "-q", "-m", "base");
  git(code, "remote", "add", "origin", origin);
  git(code, "push", "-q", "origin", "main");
  return { root, origin, code, base: git(code, "rev-parse", "HEAD") };
}

function regenerate(code, revision) {
  write(code, AGENTS_TS, agentsTs(revision));
  write(code, "apps/server/src/ahrena/frameworkBundle.ts", `bundled ${revision}\n`);
  write(code, `apps/web/public/agents/prompts/${revision}/apollo.txt`, "prompt\n");
}

// Stands in for gh: records each call, answers `pr list` with the open pull request, if any.
function fakeGh(open) {
  const calls = [];
  const bodies = [];
  const gh = (args) => {
    calls.push(args);
    const body = args.indexOf("--body-file");
    if (body !== -1) bodies.push(readFileSync(args[body + 1], "utf8"));
    if (args[1] === "list") return open;
    if (args[1] === "create") return "https://github.com/acme/code/pull/41";
    return "";
  };
  return { gh, calls, bodies };
}

function publishFrom(fx, patch, open) {
  const work = join(fx.root, `publish-${Math.random().toString(16).slice(2)}`);
  git(fx.root, "clone", "-q", fx.origin, work);
  git(work, "checkout", "-q", "--detach", fx.base);
  const fake = fakeGh(open);
  const env = {
    ...process.env,
    GITHUB_REPOSITORY: "acme/code",
    BOT_NAME: BOT.name,
    BOT_EMAIL: BOT.email,
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const result = pin().publish({ cwd: work, patch, env, gh: fake.gh });
  return { work, fake, result, calls: fake.calls.map((args) => args.join(" ")) };
}

test("#979/AC-1 the workflow runs on the framework-updated dispatch, a daily schedule and a manual run", () => {
  const triggers = workflow()
    .split(/^on:\n/m)[1]
    .split(/^\S/m)[0];
  assert.match(triggers, /^ {2}repository_dispatch:\n {4}types: \[framework-updated\]\n/m);
  assert.match(triggers, /^ {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \*"\n/m);
  assert.match(triggers, /^ {2}workflow_dispatch:\n {4}inputs:\n {6}sha:\n/m);
  assert.match(triggers, /^ {8}required: false\n/m);
});

test("#979/AC-1 the requested revision reaches the fetch only through the environment", () => {
  const text = workflow();
  for (const step of steps(jobs(text).regenerate)) {
    const script = step.split(/^ +run: /m)[1] ?? "";
    assert.doesNotMatch(
      script,
      /\$\{\{[^}]*(client_payload|inputs\.)/,
      "a requested value is expanded into a script",
    );
  }
  const fetch = steps(jobs(text).regenerate).find((step) =>
    /framework-pin-update\.cjs fetch /.test(step),
  );
  assert.ok(fetch, "no step fetches the framework through the script");
  assert.match(
    fetch,
    /REQUESTED_SHA: \$\{\{ github\.event\.client_payload\.sha \|\| inputs\.sha \}\}/,
  );
});

test("#979/AC-1 a requested revision is used only when it is 40 hexadecimal characters", () => {
  const { resolveRevision } = pin();
  assert.equal(resolveRevision("a".repeat(40)), "a".repeat(40));
  assert.equal(resolveRevision("A".repeat(40)), "a".repeat(40));
  assert.equal(resolveRevision(""), null);
  assert.equal(resolveRevision(undefined), null);
  for (const bad of [
    "main",
    "a".repeat(39),
    "a".repeat(41),
    `${"a".repeat(40)}\n`,
    "$(id)",
    "g".repeat(40),
  ]) {
    assert.throws(() => resolveRevision(bad), /40 hexadecimal/, JSON.stringify(bad));
  }
});

test("#979/AC-1 the framework is checked out at the requested revision, or main's head when none is", () => {
  const root = mkdtempSync(join(tmpdir(), "framework-pin-fetch-"));
  try {
    const framework = join(root, "framework");
    git(root, "init", "-q", "-b", "main", framework);
    git(framework, "config", "user.name", "Fixture");
    git(framework, "config", "user.email", "fixture@example.invalid");
    git(framework, "config", "uploadpack.allowAnySHA1InWant", "true");
    write(framework, "a.md", "one\n");
    git(framework, "add", "-A");
    git(framework, "commit", "-q", "-m", "one");
    const first = git(framework, "rev-parse", "HEAD");
    write(framework, "a.md", "two\n");
    git(framework, "commit", "-q", "-am", "two");
    const head = git(framework, "rev-parse", "HEAD");
    const { fetchFramework } = pin();
    assert.equal(
      fetchFramework({ dir: join(root, "at-sha"), requested: first, remote: framework }),
      first,
    );
    assert.equal(git(join(root, "at-sha"), "rev-parse", "HEAD"), first);
    assert.equal(
      fetchFramework({ dir: join(root, "at-main"), requested: "", remote: framework }),
      head,
    );
    assert.equal(git(join(root, "at-main"), "status", "--porcelain"), "");
    assert.throws(() =>
      fetchFramework({ dir: join(root, "bad"), requested: "main", remote: framework }),
    );
    assert.equal(existsSync(join(root, "bad")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#979/AC-2 a pin that moved is staged as a patch of the regenerated files only", () => {
  const fx = fixture();
  try {
    regenerate(fx.code, NEW);
    write(fx.code, "README.md", "touched by an install\n");
    const patch = join(fx.root, "pin.patch");
    const staged = pin().stage({ cwd: fx.code, patch });
    assert.deepEqual(staged, { changed: true, previous: OLD, head: NEW, base: fx.base });
    const text = readFileSync(patch, "utf8");
    assert.match(text, /frameworkAgents\.ts/);
    assert.match(text, new RegExp(`prompts/${NEW}/apollo\\.txt`));
    assert.doesNotMatch(text, /README\.md/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("#979/AC-2 the first run pushes the bump to the fixed branch, opens one pull request and turns auto-merge on", () => {
  const fx = fixture();
  try {
    regenerate(fx.code, NEW);
    const patch = join(fx.root, "pin.patch");
    pin().stage({ cwd: fx.code, patch });
    const { fake, calls, result } = publishFrom(fx, patch, "");
    assert.deepEqual(result, { number: "41", created: true });
    const branch = git(fx.origin, "rev-parse", BRANCH);
    assert.equal(git(fx.origin, "rev-parse", `${BRANCH}^`), fx.base);
    assert.equal(
      git(fx.origin, "log", "-1", "--format=%an <%ae>", BRANCH),
      `${BOT.name} <${BOT.email}>`,
    );
    const message = git(fx.origin, "log", "-1", "--format=%B", branch);
    assert.match(
      message,
      new RegExp(`^chore\\(agents\\): bump framework revision to ${NEW.slice(0, 7)}\\n`),
    );
    assert.match(message, /Refs #977/);
    assert.match(message, /^Co-Authored-By: Claude Opus 5\.5 <noreply@anthropic\.com>$/m);
    assert.equal(git(fx.origin, "show", `${BRANCH}:${AGENTS_TS}`), agentsTs(NEW).trim());
    assert.equal(calls.filter((call) => call.startsWith("pr create")).length, 1);
    const create = calls.find((call) => call.startsWith("pr create"));
    assert.match(create, new RegExp(`--head ${BRANCH}( |$)`));
    assert.match(create, /--base main( |$)/);
    assert.match(
      create,
      new RegExp(`--title chore\\(agents\\): bump framework revision to ${NEW.slice(0, 7)}`),
    );
    const [body] = fake.bodies;
    assert.match(
      body,
      new RegExp(`ahrenatechnology/ahrena-framework/compare/${OLD}\\.\\.\\.${NEW}`),
    );
    assert.match(body, /Refs #977/);
    assert.ok(calls.includes("pr merge 41 --repo acme/code --auto --squash"), calls.join("\n"));
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("#979/AC-2 a second run force-pushes the same branch and updates the open pull request instead of opening another", () => {
  const fx = fixture();
  try {
    regenerate(fx.code, NEW);
    const first = join(fx.root, "first.patch");
    pin().stage({ cwd: fx.code, patch: first });
    publishFrom(fx, first, "");
    git(fx.code, "checkout", "-q", "--", ".");
    git(fx.code, "clean", "-qfd");
    regenerate(fx.code, NEWER);
    const second = join(fx.root, "second.patch");
    pin().stage({ cwd: fx.code, patch: second });
    const { calls, result } = publishFrom(fx, second, "41");
    assert.deepEqual(result, { number: "41", created: false });
    assert.equal(
      git(fx.origin, "rev-parse", `${BRANCH}^`),
      fx.base,
      "the branch was not rebuilt on main",
    );
    assert.equal(git(fx.origin, "show", `${BRANCH}:${AGENTS_TS}`), agentsTs(NEWER).trim());
    assert.equal(calls.filter((call) => call.startsWith("pr create")).length, 0, calls.join("\n"));
    assert.match(
      calls.find((call) => call.startsWith("pr edit")) ?? "",
      /^pr edit 41 --repo acme\/code --title /,
    );
    assert.ok(calls.includes("pr merge 41 --repo acme/code --auto --squash"), calls.join("\n"));
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("#979/AC-2 a patch that reaches past the regenerated files is refused before any push", () => {
  const fx = fixture();
  try {
    write(fx.code, AGENTS_TS, agentsTs(NEW));
    write(fx.code, "README.md", "smuggled\n");
    git(fx.code, "add", "-A");
    const patch = join(fx.root, "bad.patch");
    writeFileSync(
      patch,
      spawnSync("git", ["diff", "--cached", "--binary"], { cwd: fx.code }).stdout,
    );
    assert.throws(() => publishFrom(fx, patch, ""), /README\.md/);
    assert.equal(
      spawnSync("git", ["rev-parse", "--verify", "-q", BRANCH], { cwd: fx.origin }).status,
      1,
    );
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("#979/AC-2 the publish job pushes with this repository's eunomya App token and runs no project code", () => {
  const { publish, regenerate: regen } = jobs(workflow());
  const mint = steps(publish).find((step) => step.includes("create-github-app-token"));
  assert.ok(mint, "publish mints no App token");
  assert.match(
    mint,
    /actions\/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e # v3\.5\.0/,
  );
  assert.match(mint, /^ +app-id: \$\{\{ vars\.AHRENA_EUNOMYA_APP_ID \}\}$/m);
  assert.match(mint, /^ +private-key: \$\{\{ secrets\.AHRENA_EUNOMYA_APP_PRIVATE_KEY \}\}$/m);
  assert.match(mint, /^ +permission-contents: write$/m);
  assert.match(mint, /^ +permission-pull-requests: write$/m);
  assert.doesNotMatch(mint, /^\s+(?:owner|repositories):/m);
  assert.ok(!runsProjectCode(publish), "publish holds a write token and runs project code");
  assert.match(publish, /run: node \.github\/scripts\/framework-pin-update\.cjs publish /);
  assert.doesNotMatch(regen, /secrets\.|create-github-app-token|contents: write/);
});

test("#979/AC-3 a pin already current stages nothing, so no patch is written", () => {
  const fx = fixture();
  try {
    write(fx.code, "README.md", "touched by an install\n");
    const patch = join(fx.root, "pin.patch");
    assert.deepEqual(pin().stage({ cwd: fx.code, patch }), {
      changed: false,
      previous: OLD,
      head: OLD,
      base: fx.base,
    });
    assert.equal(existsSync(patch), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("#979/AC-3 the publish job runs only when the regeneration moved the pin", () => {
  const { publish } = jobs(workflow());
  assert.match(publish, /^ {4}needs: regenerate$/m);
  assert.match(publish, /^ {4}if: needs\.regenerate\.outputs\.changed == 'true'$/m);
  const upload = steps(jobs(workflow()).regenerate).find((step) =>
    step.includes("upload-artifact@"),
  );
  assert.match(upload, /if: steps\.stage\.outputs\.changed == 'true'/);
});

// A bundle whose staged diff is past Node's default 1 MiB child-process buffer, as the real one is.
const BIG_BUNDLE = (revision) =>
  `export const FRAMEWORK_BUNDLE = "${Buffer.alloc(1536 * 1024, revision).toString("base64")}";\n`;

function regenerateBig(code, revision) {
  regenerate(code, revision);
  write(code, "apps/server/src/ahrena/frameworkBundle.ts", BIG_BUNDLE(revision));
}

// A textconv that fails makes `git diff` print part of the patch and then exit 128.
function failDiffIn(code) {
  write(code, ".git/info/attributes", "*.ts diff=refuse\n");
  git(code, "config", "diff.refuse.textconv", "false");
}

test("#995/AC-1 a staged diff over 1 MiB is written whole and publish applies it and pushes the bump", () => {
  const fx = fixture();
  try {
    regenerateBig(fx.code, NEW);
    const patch = join(fx.root, "pin.patch");
    pin().stage({ cwd: fx.code, patch });
    const expected = spawnSync("git", ["diff", "--cached", "--binary"], {
      cwd: fx.code,
      maxBuffer: 64 * 1024 * 1024,
    }).stdout;
    assert.ok(expected.length > 1024 * 1024, "the fixture diff is not over 1 MiB");
    assert.ok(readFileSync(patch).equals(expected), "the patch is not the whole staged diff");
    const { result } = publishFrom(fx, patch, "");
    assert.deepEqual(result, { number: "41", created: true });
    assert.equal(
      git(fx.origin, "show", `${BRANCH}:apps/server/src/ahrena/frameworkBundle.ts`),
      BIG_BUNDLE(NEW).trim(),
    );
    assert.equal(git(fx.origin, "show", `${BRANCH}:${AGENTS_TS}`), agentsTs(NEW).trim());
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("#995/AC-2 stage exits non-zero and writes no patch when git diff fails", () => {
  const fx = fixture();
  try {
    regenerate(fx.code, NEW);
    const patch = join(fx.root, "pin.patch");
    failDiffIn(fx.code);
    assert.throws(() => pin().stage({ cwd: fx.code, patch }), /git diff .*exit 128/);
    assert.equal(existsSync(patch), false);
    const cli = spawnSync(
      process.execPath,
      [join(__dirname, "framework-pin-update.cjs"), "stage", patch],
      { cwd: fx.code, encoding: "utf8" },
    );
    assert.notEqual(cli.status, 0);
    assert.equal(existsSync(patch), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("#995/AC-2 stage exits non-zero and writes no patch when the diff exceeds what it can read", () => {
  const fx = fixture();
  try {
    regenerateBig(fx.code, NEW);
    const patch = join(fx.root, "pin.patch");
    assert.throws(
      () => pin().stage({ cwd: fx.code, patch, maxBuffer: 64 * 1024 }),
      /git diff .*ENOBUFS/,
    );
    assert.equal(existsSync(patch), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("the workflow runs on a read-only token, one run at a time, with every job bounded", () => {
  const text = workflow();
  assert.match(text, /^permissions:\n {2}contents: read\n/m);
  assert.match(text, /^concurrency:\n {2}group: [\w-]+\n {2}cancel-in-progress: false\n/m);
  for (const [name, block] of Object.entries(jobs(text))) {
    assert.match(block, /^ {4}timeout-minutes: \d+$/m, `${name} has no timeout`);
    assert.match(block, /^ {4}permissions:\n {6}contents: read\n/m, `${name} raises its token`);
  }
});

test("the patch allowlist covers every file the pin script writes", () => {
  const script = readFileSync(
    join(__dirname, "..", "..", "scripts", "update-framework-pin.py"),
    "utf8",
  );
  const written = [...script.matchAll(/"((?:apps|packages)\/[^"]+(?:\.\w+|\/prompts))"/g)].map(
    (match) => match[1],
  );
  assert.ok(written.length >= 8, "could not read the paths the pin script writes");
  const { allowed } = pin();
  for (const path of written) {
    const sample = path.endsWith("prompts") ? `${path}/${NEW}/apollo.txt` : path;
    assert.ok(allowed(sample), `${sample} is outside the patch allowlist`);
  }
});
