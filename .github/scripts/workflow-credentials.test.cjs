const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

const { setMobileVersion } = require("./set-mobile-version.cjs");
const { RELEASE_PACKAGE_FILES, setReleaseVersion } = require("./set-release-version.cjs");

const read = (path) => readFileSync(join(__dirname, "..", path), "utf8");

function jobs(path) {
  const body = read(path).split(/^jobs:\n/m)[1];
  const found = {};
  for (const block of body.split(/^(?=  [\w-]+:\n)/m)) {
    const name = /^  ([\w-]+):\n/.exec(block)?.[1];
    if (name) found[name] = block;
  }
  return found;
}

const steps = (block) => block.split(/^ {4,6}- /m).slice(1);
const runsProjectCode = (block) =>
  /setup-vp@|setup-ci-deps|eas-local-build|expo-github-action|\b(?:vp|pnpm|npm|npx|eas) /.test(
    block,
  );

test("the web preview gives the Vercel token to the deploy step only, after an install without lifecycle scripts", () => {
  const deploy = jobs("workflows/web-preview.yml").deploy;
  assert.doesNotMatch(deploy.split(/^ {4}steps:\n/m)[0], /secrets\./);
  const withSecrets = steps(deploy).filter((step) => step.includes("secrets."));
  assert.equal(withSecrets.length, 1);
  assert.match(withSecrets[0], /name: Deploy preview/);
  assert.match(deploy, /run-install: \|\n {12}args:\n {14}- --ignore-scripts\n/);
});

const mobileWorkflows = [
  "workflows/mobile-eas-preview.yml",
  "workflows/mobile-eas-preview-build.yml",
  "workflows/mobile-eas-production.yml",
  "workflows/mobile-eas-production-build.yml",
  "workflows/mobile-nitro-cd.yml",
];

for (const path of mobileWorkflows) {
  test(`${path}: no job that installs or builds can push to the repository`, () => {
    for (const [name, block] of Object.entries(jobs(path))) {
      if (/^ {4}uses: /m.test(block)) continue;
      const writes = /contents: write|write-all|record-build-tag|create-github-app-token/.test(
        block,
      );
      assert.match(block, /^ {4}permissions:\n/m, `${name} declares its permissions`);
      assert.ok(!(writes && runsProjectCode(block)), `${name} holds a write token and runs code`);
    }
  });
}

test("jobs that push run this workflow's own actions", () => {
  for (const file of mobileWorkflows) {
    for (const [name, block] of Object.entries(jobs(file))) {
      if (!/contents: write|create-github-app-token/.test(block)) continue;
      const jobSteps = steps(block);
      const checkout = jobSteps.findIndex((step) => /^ +ref: .*\b(?:inputs|needs)\./m.test(step));
      if (checkout === -1) continue;
      const local = jobSteps.slice(checkout).filter((step) => /^ +uses: \.\//m.test(step));
      assert.equal(local.length, 0, `${file} ${name} runs a local action from another checkout`);
    }
  }
});

test("release deploys give the Vercel token to the deploy step only", () => {
  const all = jobs("workflows/release.yml");
  for (const name of ["build_web", "build_marketing"]) {
    assert.doesNotMatch(all[name].split(/^ {4}steps:\n/m)[0], /secrets\.VERCEL/);
    const withToken = steps(all[name]).filter((step) => step.includes("secrets.VERCEL_TOKEN"));
    assert.equal(withToken.length, 1);
    assert.match(withToken[0], /name: Build staged deployment/);
  }
});

test("the version override token covers this repository only", () => {
  const { version, production } = jobs("workflows/mobile-eas-production.yml");
  const mint = steps(version).find((step) => step.includes("create-github-app-token"));
  assert.doesNotMatch(mint, /^\s+(?:owner|repositories):/m);
  assert.match(mint, /^\s+permission-contents: write$/m);
  assert.doesNotMatch(production, /RELEASE_APP|create-github-app-token/);
});

test("the release version bump is pushed by a job that installs nothing, with a token for this repository only", () => {
  const { finalize } = jobs("workflows/release.yml");
  const mint = steps(finalize).find((step) => step.includes("create-github-app-token"));
  assert.doesNotMatch(mint, /^\s+(?:owner|repositories):/m);
  assert.match(mint, /^\s+permission-contents: write$/m);
  assert.ok(!runsProjectCode(finalize), "finalize holds a write token and runs code");
  assert.match(finalize, /run: node \.github\/scripts\/set-release-version\.cjs /);
});

const forkPreview = jobs("workflows/mobile-eas-preview-fork.yml");
const forkPreviewScript = (id) =>
  new (Object.getPrototypeOf(async () => {}).constructor)(
    "github",
    "context",
    "core",
    steps(forkPreview.request)
      .find((step) => step.startsWith(`id: ${id}\n`))
      .split(/^ {10}script: \|\n/m)[1]
      .split(/^ {0,11}\S/m)[0]
      .replace(/^ {12}/gm, ""),
  );
const authorize = forkPreviewScript("authorize");
const pin = forkPreviewScript("pin");
const forkPreviewEnvironment = /^ {10}ENVIRONMENT: (\S+)$/m.exec(forkPreview.request)[1];

test("a fork preview is requested by a job that reads no secrets and checks out nothing", () => {
  const { request } = forkPreview;
  assert.doesNotMatch(request, /secrets\.|actions\/checkout|^ {4}environment:/m);
  assert.ok(!runsProjectCode(request), "request runs project code");
  assert.match(request, /^ {6}sha: \$\{\{ steps\.pin\.outputs\.sha \}\}$/m);
  const pinStep = steps(request).find((step) => step.startsWith("id: pin\n"));
  assert.match(
    request,
    /^ {4}if: github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\) \|\| startsWith\(github\.ref, 'refs\/tags\/mobile-preview-fork\/'\)$/m,
  );
  assert.match(
    pinStep,
    /^ {8}if: steps\.authorize\.outputs\.authorized == 'true' && startsWith\(github\.ref, 'refs\/tags\/mobile-preview-fork\/'\)$/m,
  );
});

test("no workflow uses pull_request_target, which GitHub blocks on this public repository (#725)", () => {
  const { readdirSync } = require("node:fs");
  const dir = join(__dirname, "..", "workflows");
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    // Any form: a block key, `on: pull_request_target` or a list entry. Comments may name it.
    const triggers = readFileSync(join(dir, file), "utf8")
      .split(/^jobs:\n/m)[0]
      .replace(/#.*$/gm, "");
    assert.doesNotMatch(triggers, /\bpull_request_target\b/, file);
  }
});

test("every fork preview job that reads a secret or runs the PR's code waits in the environment and builds the requested commit", () => {
  const { request: _request, isolate, comment, "release-ref": release, ...gated } = forkPreview;
  assert.deepEqual(Object.keys(gated), ["preview", "android-build", "ios-build"]);
  for (const [name, block] of Object.entries(gated)) {
    assert.match(block, /^ {4}needs: (?:request|\[request, preview\])$/m, name);
    assert.ok(
      block.includes(`\n    environment:\n      name: ${forkPreviewEnvironment}\n`),
      `${name} waits in ${forkPreviewEnvironment}`,
    );
    assert.doesNotMatch(block, /github\.event\.pull_request\.head/, name);
    const refs = Array.from(block.matchAll(/^ {10}ref: (.+)$/gm), (match) => match[1]);
    assert.deepEqual(refs, ["${{ needs.request.outputs.sha }}"], name);
    const jobSteps = steps(block);
    assert.match(jobSteps[0], /^name: Confirm the PR is still open\n/, name);
    assert.ok(jobSteps.findIndex((step) => /secrets\.|actions\/checkout/.test(step)) > 0, name);
  }
  assert.match(
    gated.preview,
    /^ {4}if: needs\.request\.outputs\.sha != '' && startsWith\(github\.ref, 'refs\/tags\/mobile-preview-fork\/'\)$/m,
  );
  assert.doesNotMatch(comment, /secrets\.|^ +ref: |github\.event\.pull_request\.head/m);
  for (const [name, block] of Object.entries({ isolate, release })) {
    assert.doesNotMatch(block, /secrets\.|actions\/checkout|^ {4}environment:/m, name);
    assert.ok(!runsProjectCode(block), `${name} runs project code`);
  }
});

async function runPin(environment, sha = "a".repeat(40), onMain = "behind") {
  process.env.DEFAULT_BRANCH = "main";
  process.env.PR_NUMBER = "7";
  process.env.HEAD_SHA = sha;
  const outputs = {};
  const written = { comments: [], summary: "", failed: "" };
  await pin(
    {
      async request(route, params) {
        assert.equal(route, "GET /repos/{owner}/{repo}/environments/{environment_name}");
        assert.equal(params.environment_name, forkPreviewEnvironment);
        if (!environment) throw Object.assign(new Error("missing"), { status: 404 });
        return { data: environment };
      },
      rest: {
        issues: { createComment: async ({ body }) => written.comments.push(body) },
        repos: {
          async compareCommitsWithBasehead({ basehead }) {
            assert.equal(basehead, `main...${"d".repeat(40)}`);
            return { data: { status: onMain } };
          },
        },
      },
    },
    {
      repo: { owner: "example", repo: "app" },
      serverUrl: "https://github.example",
      runId: 99,
      actor: "github-actions[bot]",
      ref: "refs/tags/mobile-preview-fork/98-1",
      sha: "d".repeat(40),
    },
    {
      setFailed: (message) => (written.failed = message),
      setOutput: (name, value) => (outputs[name] = value),
      summary: {
        addRaw(text) {
          written.summary += text;
          return this;
        },
        async write() {},
      },
    },
  );
  return { outputs, ...written };
}

test("a fork preview request names the commit where the reviewer reads it", async () => {
  process.env.ENVIRONMENT = forkPreviewEnvironment;
  const sha = "a".repeat(40);
  const reviewers = { type: "required_reviewers", reviewers: [{ type: "Team" }] };
  const named = await runPin({ protection_rules: [{ type: "branch_policy" }, reviewers] });
  assert.deepEqual(named.outputs, { sha });
  assert.equal(named.failed, "");
  assert.deepEqual(named.comments, [named.summary]);
  assert.ok(named.summary.includes(`https://github.example/example/app/pull/7/commits/${sha}`));
  assert.ok(named.summary.includes("https://github.example/example/app/actions/runs/99"));
  // Quoted, or YAML would end the title at the " #".
  assert.match(
    read("workflows/mobile-eas-preview-fork.yml"),
    /^run-name: "\$\{\{ format\('Mobile preview of #\{0\} at \{1\}', inputs\.pr_number, inputs\.head_sha\) \}\}"$/m,
  );
});

test("a fork preview request builds nothing unless the environment has required reviewers", async () => {
  process.env.ENVIRONMENT = forkPreviewEnvironment;
  for (const environment of [
    undefined,
    {},
    { protection_rules: [] },
    { protection_rules: [{ type: "branch_policy" }, { type: "wait_timer", wait_timer: 5 }] },
    { protection_rules: [{ type: "required_reviewers", reviewers: [] }] },
  ]) {
    const refused = await runPin(environment);
    assert.deepEqual([refused.outputs, refused.comments, refused.summary], [{}, [], ""]);
    assert.match(refused.failed, /no required reviewers/);
  }
  const noCommit = await runPin(
    { protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User" }] }] },
    "main",
  );
  assert.deepEqual([noCommit.outputs, noCommit.comments], [{}, []]);
  assert.match(noCommit.failed, /no head commit/);
  for (const status of ["ahead", "diverged"]) {
    const offMain = await runPin(
      { protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User" }] }] },
      "a".repeat(40),
      status,
    );
    assert.deepEqual([offMain.outputs, offMain.comments], [{}, []]);
    assert.match(offMain.failed, /not a commit of main/);
  }
});

const FORK_SHA = "b".repeat(40);
const forkPull = (overrides = {}) => ({
  number: 7,
  state: "open",
  head: { sha: FORK_SHA, repo: { full_name: "someone/app" } },
  ...overrides,
});

async function runAuthorize({
  permission = "write",
  pull = forkPull(),
  number = "7",
  sha = FORK_SHA,
  actor = "labeler",
  ref = "refs/heads/main",
} = {}) {
  process.env.ISOLATED_REF_PREFIX = "refs/tags/mobile-preview-fork/";
  process.env.PR_NUMBER = number;
  process.env.HEAD_SHA = sha;
  const outputs = {};
  let failed = "";
  await authorize(
    {
      rest: {
        repos: {
          async getCollaboratorPermissionLevel({ username }) {
            assert.equal(username, actor);
            return { data: { permission } };
          },
        },
        pulls: {
          async get({ pull_number }) {
            assert.equal(pull_number, 7);
            return { data: pull };
          },
        },
      },
    },
    { repo: { owner: "example", repo: "app" }, actor, ref },
    {
      info() {},
      warning() {},
      setFailed: (message) => (failed = message),
      setOutput: (name, value) => (outputs[name] = value),
    },
  );
  return { outputs, failed };
}

for (const [permission, authorized] of [
  ["admin", "true"],
  ["maintain", "true"],
  ["write", "true"],
  ["triage", "false"],
  ["read", "false"],
  ["none", "false"],
]) {
  test(`a fork preview requested with ${permission} access ${authorized === "true" ? "builds" : "builds nothing"}`, async () => {
    const { outputs } = await runAuthorize({ permission });
    assert.equal(outputs.authorized, authorized);
    assert.equal(outputs.pr_number, authorized === "true" ? "7" : undefined);
  });
}

test("#830 on the isolated tag, only the isolate job's dispatch skips the access check", async () => {
  const tag = "refs/tags/mobile-preview-fork/98-1";
  const fromIsolate = await runAuthorize({
    actor: "github-actions[bot]",
    ref: tag,
    permission: "none",
  });
  assert.equal(fromIsolate.outputs.authorized, "true");
  for (const ref of ["refs/heads/main", "refs/heads/other", "refs/tags/v1.0.0"]) {
    const { outputs } = await runAuthorize({
      actor: "github-actions[bot]",
      ref,
      permission: "none",
    });
    assert.equal(outputs.authorized, "false", ref);
  }
  const person = await runAuthorize({ actor: "reader", ref: tag, permission: "read" });
  assert.equal(person.outputs.authorized, "false");
  const stale = await runAuthorize({
    actor: "github-actions[bot]",
    ref: tag,
    pull: forkPull({ head: { sha: "c".repeat(40), repo: { full_name: "someone/app" } } }),
  });
  assert.equal(stale.outputs.authorized, "false");
});

test("#830 the request on main tags main's commit under the isolated prefix and dispatches the build there", async () => {
  const { isolate } = forkPreview;
  assert.match(
    isolate,
    /^ {4}if: needs\.request\.outputs\.authorized == 'true' && github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)$/m,
  );
  assert.match(isolate, /^ {4}permissions:\n {6}contents: write\n {6}actions: write\n {4}steps:/m);
  const script = steps(isolate)[0]
    .split(/^ {10}script: \|\n/m)[1]
    .replace(/^ {12}/gm, "");
  const run = new (Object.getPrototypeOf(async () => {}).constructor)(
    "github",
    "context",
    "core",
    script,
  );
  assert.equal(/^ {10}ISOLATED_REF_PREFIX: (\S+)$/m.exec(isolate)[1], ISOLATED_REF_PREFIX);
  process.env.ISOLATED_REF_PREFIX = ISOLATED_REF_PREFIX;
  process.env.PR_NUMBER = "7";
  process.env.HEAD_SHA = FORK_SHA;
  const calls = [];
  await run(
    {
      rest: { git: { createRef: async (params) => calls.push(["tag", params]) } },
      request: async (route, params) => {
        calls.push(["dispatch", route, params]);
        return { data: undefined };
      },
    },
    { repo: { owner: "example", repo: "app" }, runId: 98, runAttempt: 1, sha: "d".repeat(40) },
    {
      summary: {
        addRaw() {
          return this;
        },
        async write() {},
      },
    },
  );
  const ref = `${ISOLATED_REF_PREFIX}98-1`;
  assert.deepEqual(calls, [
    ["tag", { owner: "example", repo: "app", ref, sha: "d".repeat(40) }],
    [
      "dispatch",
      "POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches",
      {
        owner: "example",
        repo: "app",
        workflow_id: "mobile-eas-preview-fork.yml",
        ref,
        inputs: { pr_number: "7", head_sha: FORK_SHA },
      },
    ],
  ]);
  const deleted = [];
  await assert.rejects(
    run(
      {
        rest: {
          git: {
            createRef: async () => {},
            deleteRef: async ({ ref: gone }) => deleted.push(gone),
          },
        },
        request: async () => {
          throw new Error("dispatch refused");
        },
      },
      { repo: { owner: "example", repo: "app" }, runId: 98, runAttempt: 2, sha: "d".repeat(40) },
      {
        summary: {
          addRaw() {
            return this;
          },
          async write() {},
        },
      },
    ),
    /dispatch refused/,
  );
  assert.deepEqual(deleted, ["tags/mobile-preview-fork/98-2"]);
  assert.match(
    forkPreview["release-ref"],
    /^ {4}if: always\(\) && startsWith\(github\.ref, 'refs\/tags\/mobile-preview-fork\/'\)$/m,
  );
});

test("a fork preview request builds nothing for a closed, same-repo or moved PR, or a malformed commit", async () => {
  for (const pull of [
    forkPull({ state: "closed" }),
    forkPull({ head: { sha: FORK_SHA, repo: { full_name: "example/app" } } }),
    forkPull({ head: { sha: "c".repeat(40), repo: { full_name: "someone/app" } } }),
  ]) {
    const { outputs } = await runAuthorize({ pull });
    assert.deepEqual(outputs, { authorized: "false" });
  }
  for (const [number, sha] of [
    ["7", "main"],
    ["7", FORK_SHA.slice(0, 7)],
    ["0", FORK_SHA],
    ["x", FORK_SHA],
  ]) {
    const { outputs, failed } = await runAuthorize({ number, sha });
    assert.deepEqual(outputs, { authorized: "false" });
    assert.match(failed, /40-character head commit/);
  }
});

test("a version override rewrites only the app version", () => {
  const config = read("../apps/mobile/app.config.ts");
  const next = setMobileVersion(config, "9.8.7");
  assert.match(
    next,
    /^ {2}version: brandEnvironmentValue\(repoEnv, "AHRENA_CODE_MOBILE_VERSION"\) \?\? "9\.8\.7",$/m,
  );
  assert.equal(setMobileVersion(next, "9.8.7"), next);
  assert.deepEqual(
    next.split("\n").filter((line, index) => line !== config.split("\n")[index]).length,
    1,
  );
  for (const version of ["", "1", "1.2.3.4", "1.2-beta", '1.2", extra: "x']) {
    assert.throws(() => setMobileVersion(config, version), /two or three dot-separated integers/);
  }
  assert.throws(() => setMobileVersion("export default {};", "1.2.3"), /Could not update/);
});

test("a release version bump rewrites only the version of each release manifest", () => {
  const listed = /releasePackageFiles = \[\n([^\]]+)\]/.exec(
    read("../scripts/lib/tagged-source-version.ts"),
  )[1];
  assert.deepEqual(
    RELEASE_PACKAGE_FILES,
    Array.from(listed.matchAll(/"([^"]+)"/g), (m) => m[1]),
  );
  for (const file of RELEASE_PACKAGE_FILES) {
    const manifest = read(`../${file}`);
    const next = setReleaseVersion(manifest, "98.7.6");
    assert.equal(JSON.parse(next).version, "98.7.6");
    assert.deepEqual(
      { ...JSON.parse(next), version: "" },
      { ...JSON.parse(manifest), version: "" },
    );
    assert.equal(setReleaseVersion(next, "98.7.6"), next);
    assert.deepEqual(
      next.split("\n").filter((line, index) => line !== manifest.split("\n")[index]).length,
      1,
    );
  }
  for (const version of ["", "1", "1.2", "v1.2.3", '1.2.3", "x": "y']) {
    assert.throws(() => setReleaseVersion('{\n  "version": "1.0.0"\n}\n', version), /Invalid/);
  }
  assert.equal(
    setReleaseVersion('{\n  "version": "1.0.0"\n}\n', "1.2.3-rc.1"),
    '{\n  "version": "1.2.3-rc.1"\n}\n',
  );
  assert.throws(() => setReleaseVersion('{\n  "name": "x"\n}\n', "1.2.3"), /exactly one/);
});

test("PR sizing is read-only and its publisher never executes a PR checkout or artifact", () => {
  const check = read("workflows/pr-size-check.yml");
  const publisher = read("workflows/pr-size-publish.yml");
  assert.match(check, /\n  pull_request:\n/);
  assert.doesNotMatch(check, /pull_request_target|:\s*write|secrets\./);
  assert.match(publisher, /\n  workflow_run:\n/);
  assert.match(publisher, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(
    publisher,
    /pull_request_target|secrets\.|download-artifact|restore-cache|head_sha|contents: write/,
  );
  assert.ok(!runsProjectCode(publisher), "publisher installs no PR-controlled dependencies");
});

test("PR metadata publication rejects unrelated runs and stale or foreign PR heads before reading their diff", async () => {
  const { publish } = require("./pr-size.cjs");
  const sha = "a".repeat(40);
  const valid = {
    event: "pull_request",
    conclusion: "success",
    path: ".github/workflows/pr-size-check.yml",
    repository: { full_name: "example/app" },
    head_sha: sha,
  };
  const context = {
    repo: { owner: "example", repo: "app" },
    payload: { workflow_run: { id: 99 } },
  };
  const core = { info() {} };
  for (const override of [
    { event: "push" },
    { conclusion: "failure" },
    { path: ".github/workflows/other.yml" },
    { repository: { full_name: "attacker/app" } },
  ]) {
    await publish({
      context,
      core,
      github: {
        rest: { actions: { getWorkflowRun: async () => ({ data: { ...valid, ...override } }) } },
        paginate: async () => assert.fail("untrusted run must not access PR metadata"),
      },
    });
  }
  for (const change of [
    { head: { sha: "b".repeat(40) } },
    { state: "closed" },
    { base: { repo: { full_name: "attacker/app" } } },
  ]) {
    const pr = {
      number: 7,
      state: "open",
      head: { sha },
      base: { repo: { full_name: "example/app" } },
      ...change,
    };
    await publish({
      context,
      core,
      github: {
        rest: {
          actions: { getWorkflowRun: async () => ({ data: valid }) },
          repos: { listPullRequestsAssociatedWithCommit() {} },
          pulls: { get: async () => ({ data: pr }) },
        },
        paginate: async () => [{ number: 7 }],
      },
    });
  }
});

const releaseJobs = jobs("workflows/ahrena-release.yml");
const compilesThirdPartyCode = (block) =>
  /\bcargo\b|build-release\.sh (?:fetch|build-)|native\/vpn-engine\/build\.sh(?! --arch "\$\{\{ matrix\.arch \}\}" --sign-only)/.test(
    block,
  );

test("the release candidate compiles third-party code only in jobs with no environment and no secrets (#443)", () => {
  const compiling = Object.entries(releaseJobs).filter(([, block]) =>
    compilesThirdPartyCode(block),
  );
  const names = compiling.map(([name]) => name);
  for (const name of ["vpn-engine", "vpn-client", "vpn-helper"])
    assert.ok(names.includes(name), name);
  for (const [name, block] of compiling) {
    assert.doesNotMatch(block, /^ {4}environment:|secrets\./m, name);
    if (name !== "desktop") assert.match(block, /^ {4}permissions:\n {6}contents: read\n/m, name);
  }
});

test("the jobs that hold the signing identity run codesign on checked artifacts and compile nothing (#443)", () => {
  for (const name of ["vpn-sign", "macos"]) {
    assert.ok(releaseJobs[name], name);
    assert.match(releaseJobs[name], /^ {4}environment: release$/m, name);
    assert.ok(!compilesThirdPartyCode(releaseJobs[name]), `${name} compiles fetched code`);
  }
  assert.doesNotMatch(read("workflows/ahrena-release.yml"), /codesign is the only user/);
});

test("the helper is built from the cdhashes the signing job published, never from the macos job (#443)", () => {
  const helper = releaseJobs["vpn-helper"];
  assert.match(helper, /^ {4}needs: \[preflight, vpn-sign\]$/m);
  assert.match(helper, /needs\.vpn-sign\.outputs\./);
  assert.match(releaseJobs.macos, /^ {4}needs: \[preflight, vpn-sign, vpn-helper\]$/m);
});

test("the release guard demands both cdhash pins for a bundle that carries only the helper binary", () => {
  const guard = /^ {10}helper_found=""\n[\s\S]*?^ {10}fi$(?=\n {6}- name: Notarize)/m.exec(
    releaseJobs.macos,
  )?.[0];
  assert.ok(guard, "the pin guard is in the macos job");
  const root = mkdtempSync(join(tmpdir(), "release-guard-"));
  try {
    const app = join(root, "app");
    mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
    writeFileSync(join(app, "Contents/MacOS/ahrena-vpn-helper"), "");
    const run = (pins) =>
      spawnSync("bash", ["-c", `set -euo pipefail\n${guard}`], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, app, ...pins },
      });

    const unpinned = run({});
    assert.notEqual(unpinned.status, 0);
    assert.match(unpinned.stdout, /::error::AHRENA_VPN_ENGINE_CDHASH must be set/);
    assert.doesNotMatch(unpinned.stderr, /unbound variable/);

    const pinned = run({
      AHRENA_VPN_ENGINE_CDHASH: "a".repeat(40),
      AHRENA_VPN_CLIENT_CDHASH: "b".repeat(40),
    });
    assert.equal(pinned.status, 0, pinned.stdout + pinned.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#696 gates promotion on isolated native memory checks", () => {
  const smoke = releaseJobs["memory-smoke"];
  assert.ok(smoke);
  assert.doesNotMatch(smoke, /secrets\.|environment:|contents: write/);
  assert.match(smoke, /persist-credentials: false/);
  assert.match(smoke, /smoke-owned-memory/);
  assert.match(releaseJobs.publish, /needs: .*memory-smoke/);
  for (const job of [releaseJobs.macos, releaseJobs.desktop]) {
    assert.match(job, /prepare-release-memory/);
    assert.doesNotMatch(job, /smoke-owned-memory/);
  }
});
test("#696 builds Windows ARM64 from pinned source in an isolated job", () => {
  const build = releaseJobs["memory-arm"];
  assert.ok(build);
  assert.match(build, /windows-11-arm/);
  assert.match(build, /persist-credentials: false/);
  assert.doesNotMatch(build, /secrets\.|environment:|contents: write/);
  assert.match(releaseJobs.desktop, /needs.memory-arm.outputs.digest/);
  assert.match(releaseJobs["memory-smoke"], /windows-11-arm/);
});

// A run's cache token can write entries under the run's own ref, and runs on
// main restore main's entries. So code from a fork never runs on a ref that can be
// main: only on a tag under this prefix, which no trusted run restores from.
const ISOLATED_REF_PREFIX = "refs/tags/mobile-preview-fork/";

function triggers(text) {
  const head = text.split(/^jobs:\n/m)[0].replace(/#.*$/gm, "");
  const inline = /^on: (.+)$/m.exec(head)?.[1];
  if (inline) return inline.replace(/[[\]\s]/g, "").split(",");
  const block = /^on:\n((?:(?: {2}.*)?\n)+)/m.exec(head)?.[1] ?? "";
  return Array.from(block.matchAll(/^ {2}([a-z_]+):/gm), (match) => match[1]);
}

test("#830 every job that runs fork code runs only on an isolated tag, never on a ref that can be main", () => {
  const { readdirSync } = require("node:fs");
  const dir = join(__dirname, "..", "workflows");
  let checked = 0;
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const text = readFileSync(join(dir, file), "utf8");
    // A pull_request run writes caches under refs/pull/N/merge only.
    if (triggers(text).every((name) => name === "pull_request")) continue;
    for (const [name, block] of Object.entries(jobs(`workflows/${file}`))) {
      const forkCode =
        /^ +allow-unsafe-pr-checkout: true$|refs\/pull\/|gh pr checkout|^ +repository: \$\{\{/m;
      if (!forkCode.test(block)) continue;
      checked += 1;
      const condition = /^ {4}if: (.+)$/m.exec(block)?.[1] ?? "";
      // One of the terms ANDed together must be the guard itself, so no `!`,
      // `||` or wrapping can turn it around.
      assert.doesNotMatch(
        condition,
        /\|\||\$\{\{/,
        `${file} ${name}: write the condition as plain && terms`,
      );
      assert.ok(
        condition.split(" && ").includes(`startsWith(github.ref, '${ISOLATED_REF_PREFIX}')`),
        `${file} ${name} runs fork code on a run whose ref can be main, so it can write main's caches`,
      );
      // Sticky disks are shared across refs, so the tag does not isolate them.
      assert.doesNotMatch(
        block,
        /useblacksmith\/stickydisk/,
        `${file} ${name} mounts a sticky disk`,
      );
      for (const step of steps(block).filter((step) => step.includes("eas-local-build"))) {
        assert.match(step, /^ +cache: "false"$/m, `${file} ${name} builds with a cache`);
      }
    }
  }
  assert.ok(checked >= 3, "the fork preview's build jobs are checked");
});

// Expo limits a token by account and role, never by project. The shared preview
// token can therefore write the clients and updates that same-repo previews reuse,
// and fork code that holds it could replace them. Fork code holds only a token of
// a separate Expo account, and every EAS command it runs targets that account's
// project, so nothing it uploads lands where a trusted preview looks.
const FORK_EXPO_SECRET = "EXPO_FORK_PREVIEW_TOKEN";
const runsForkCode = (block) =>
  /^ +allow-unsafe-pr-checkout: true$|refs\/pull\/|gh pr checkout|^ +repository: \$\{\{/m.test(
    block,
  );

test("#833 a job that runs fork code holds no Expo token of the shared preview project", () => {
  const { readdirSync } = require("node:fs");
  const dir = join(__dirname, "..", "workflows");
  let checked = 0;
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    for (const [name, block] of Object.entries(jobs(`workflows/${file}`))) {
      if (!runsForkCode(block)) continue;
      checked += 1;
      const secrets = new Set(Array.from(block.matchAll(/secrets\.(\w+)/g), (match) => match[1]));
      assert.deepEqual(
        [...secrets].filter((secret) => secret !== FORK_EXPO_SECRET),
        [],
        `${file} ${name} runs fork code with a secret other than ${FORK_EXPO_SECRET}`,
      );
      assert.doesNotMatch(block, /^ +secrets: inherit$/m, `${file} ${name} inherits secrets`);
      if (!secrets.has(FORK_EXPO_SECRET)) continue;
      // Job-level, so no step, script or action of the PR runs EAS against the shared project.
      const jobEnv = /^ {4}env:\n((?: {6}.+\n)+)/m.exec(block)?.[1] ?? "";
      assert.match(
        jobEnv,
        /^ {6}AHRENA_CODE_EAS_PROJECT_ID: \$\{\{ vars\.EXPO_FORK_PREVIEW_PROJECT_ID \}\}$/m,
        `${file} ${name} targets the fork preview project`,
      );
      assert.match(
        jobEnv,
        /^ {6}AHRENA_CODE_EAS_OWNER: \$\{\{ vars\.EXPO_FORK_PREVIEW_OWNER \}\}$/m,
        `${file} ${name} targets the fork preview account`,
      );
    }
  }
  assert.ok(checked >= 3, "the fork preview's build jobs are checked");
  assert.doesNotMatch(read("workflows/mobile-eas-preview-fork.yml"), /EXPO_PREVIEW_TOKEN/);
});

test("#833 the app config moves its EAS project, update URL and owner together, and keeps the shared project by default", () => {
  const config = read("../apps/mobile/app.config.ts");
  assert.match(config, /^const SHARED_EAS_PROJECT_ID = "d763fcb8-d37c-41ea-a773-b54a0ab4a454";$/m);
  assert.match(
    config,
    /^const easProjectId =\n {2}brandEnvironmentValue\(repoEnv, "AHRENA_CODE_EAS_PROJECT_ID"\) \|\| SHARED_EAS_PROJECT_ID;$/m,
  );
  assert.match(config, /^ {4}url: `https:\/\/u\.expo\.dev\/\$\{easProjectId\}`,$/m);
  assert.match(config, /^ {6}projectId: easProjectId,$/m);
  assert.match(
    config,
    /^ {2}owner: brandEnvironmentValue\(repoEnv, "AHRENA_CODE_EAS_OWNER"\) \|\| "pingdotgg",$/m,
  );
  assert.equal(config.match(/d763fcb8-d37c-41ea-a773-b54a0ab4a454/g).length, 1);
});

test("#833 a fork preview reuses no client of the shared project, whose clients cannot load its updates", () => {
  const { preview, comment } = forkPreview;
  assert.doesNotMatch(preview, /mobile-(?:android|ios)-preview-build\/|accounts\/pingdotgg/);
  assert.match(preview, /^ {6}project_id: \$\{\{ vars\.EXPO_FORK_PREVIEW_PROJECT_ID \}\}$/m);
  assert.match(
    comment,
    /^ {10}AHRENA_CODE_EAS_PROJECT_ID: \$\{\{ needs\.preview\.outputs\.project_id \}\}$/m,
  );
});
