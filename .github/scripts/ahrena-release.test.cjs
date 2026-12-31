const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  assertCandidateSource,
  assertPublishSource,
  recordArtifacts,
  resolveReleaseRun,
  releaseFlags,
  macAppBundle,
} = require("./ahrena-release.cjs");

const sha = "a".repeat(40);
function fixture() {
  const missing = async () => {
    throw Object.assign(new Error("missing"), { status: 404 });
  };
  return {
    version: "0.2.0",
    expectedSha: sha,
    context: {
      repo: { owner: "ahrenatechnology", repo: "ahrena-code" },
      ref: "refs/heads/main",
      sha,
      runId: 123,
    },
    github: {
      rest: {
        repos: {
          getBranch: async () => ({ data: { protected: true, commit: { sha } } }),
          getReleaseByTag: missing,
        },
        git: { getRef: missing },
        actions: {
          listWorkflowRuns: async () => ({
            data: {
              workflow_runs: [
                {
                  head_sha: sha,
                  status: "completed",
                  conclusion: "success",
                  html_url: "https://example.test/ci",
                },
              ],
            },
          }),
        },
      },
    },
  };
}

test("admits an unused numeric version on the reviewed protected main commit", async () => {
  assert.deepEqual(await assertCandidateSource(fixture()), {
    version: "0.2.0",
    sourceCommit: sha,
    ciRunUrl: "https://example.test/ci",
    workflowRunId: 123,
  });
});

for (const version of ["1.0.0", "0.2.0-rc.1", "0.2.0+build", "0.02.0"]) {
  test(`rejects version ${version}`, async () => {
    await assert.rejects(assertCandidateSource({ ...fixture(), version }), /numeric/);
  });
}

test("rejects stale approval and a moved or unprotected main", async () => {
  const input = fixture();
  await assert.rejects(
    assertCandidateSource({ ...input, expectedSha: "b".repeat(40) }),
    /approved source/,
  );
  for (const branch of [
    { protected: false, commit: { sha } },
    { protected: true, commit: { sha: "b".repeat(40) } },
  ]) {
    input.github.rest.repos.getBranch = async () => ({ data: branch });
    await assert.rejects(assertCandidateSource(input), /Main must/);
  }
});

test("publish admits main that advanced past the approved commit", async () => {
  const input = fixture();
  const head = "c".repeat(40);
  const calls = [];
  input.github.rest.repos.getBranch = async () => ({
    data: { protected: true, commit: { sha: head } },
  });
  input.github.rest.repos.compareCommitsWithBasehead = async (params) => {
    calls.push(params.basehead);
    return { data: { status: "ahead", ahead_by: 3, behind_by: 0 } };
  };
  await assert.rejects(assertCandidateSource(input), /Main must/);
  const result = await assertPublishSource(input);
  assert.equal(result.sourceCommit, sha);
  assert.deepEqual(calls, [`${sha}...${head}`]);
});

test("publish rejects an approved commit that left protected main", async () => {
  const head = "c".repeat(40);
  for (const comparison of [
    { status: "diverged", ahead_by: 2, behind_by: 1 },
    { status: "behind", ahead_by: 0, behind_by: 1 },
  ]) {
    const input = fixture();
    input.github.rest.repos.getBranch = async () => ({
      data: { protected: true, commit: { sha: head } },
    });
    input.github.rest.repos.compareCommitsWithBasehead = async () => ({ data: comparison });
    await assert.rejects(assertPublishSource(input), /no longer an ancestor/);
  }
  const input = fixture();
  input.github.rest.repos.getBranch = async () => ({ data: { protected: false, commit: { sha } } });
  await assert.rejects(assertPublishSource(input), /Main must/);
  const missing = fixture();
  missing.github.rest.repos.getBranch = async () => ({
    data: { protected: true, commit: { sha: head } },
  });
  missing.github.rest.repos.compareCommitsWithBasehead = async () => {
    throw Object.assign(new Error("No common ancestor"), { status: 404 });
  };
  await assert.rejects(assertPublishSource(missing), /No common ancestor/);
  await assert.rejects(
    assertPublishSource({ ...fixture(), expectedSha: "b".repeat(40) }),
    /approved source/,
  );
});

test("rejects branch builds and missing, failed or unfinished CI", async () => {
  const input = fixture();
  await assert.rejects(
    assertCandidateSource({ ...input, context: { ...input.context, ref: "refs/heads/feature" } }),
    /main/,
  );
  for (const runs of [
    [],
    [{ head_sha: sha, status: "in_progress", conclusion: null }],
    [{ head_sha: sha, status: "completed", conclusion: "failure" }],
  ]) {
    input.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: runs } });
    await assert.rejects(assertCandidateSource(input), /push CI/);
  }
});

test("rejects existing tags/releases and fails closed on API authorization errors", async () => {
  for (const key of ["tag", "release"]) {
    const input = fixture();
    if (key === "tag") input.github.rest.git.getRef = async () => ({ data: {} });
    else input.github.rest.repos.getReleaseByTag = async () => ({ data: {} });
    await assert.rejects(assertCandidateSource(input), /already has/);
  }
  const input = fixture();
  input.github.rest.git.getRef = async () => {
    throw Object.assign(new Error("forbidden"), { status: 403 });
  };
  await assert.rejects(assertCandidateSource(input), /forbidden/);
});

test("records final bytes and refreshes updater hashes after notarization", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahrena-release-test-"));
  try {
    fs.writeFileSync(path.join(dir, "app.zip"), "zip");
    fs.writeFileSync(path.join(dir, "app.dmg"), "stapled image");
    fs.writeFileSync(
      path.join(dir, "latest-mac.yml"),
      "version: 0.2.0\nfiles:\n  - url: app.zip\n    sha512: stale\n    size: 1\n  - url: app.dmg\n    sha512: stale\n    size: 1\npath: app.zip\nsha512: stale\nreleaseDate: '2026-12-12T00:00:00Z'\n",
    );
    await recordArtifacts(dir, "mac", "arm64", {
      RELEASE_VERSION: "0.2.0",
      GITHUB_SHA: sha,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "ahrenatechnology/ahrena-code",
      GITHUB_RUN_ID: "123",
      GITHUB_RUN_ATTEMPT: "1",
    });
    const result = JSON.parse(fs.readFileSync(path.join(dir, "RELEASE_MANIFEST.json")));
    assert.equal(result.sourceCommit, sha);
    assert.equal(result.files.length, 3);
    assert.equal(
      result.files.find((file) => file.name === "app.dmg").sha256,
      crypto.createHash("sha256").update("stapled image").digest("hex"),
    );
    const updater = fs.readFileSync(path.join(dir, "latest-mac.yml"), "utf8");
    assert.ok(
      updater.includes(crypto.createHash("sha512").update("stapled image").digest("base64")),
    );
    assert.ok(!updater.includes("stale"));
    assert.match(fs.readFileSync(path.join(dir, "SHA256SUMS"), "utf8"), /latest-mac.yml/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("round-trips AppImage block map sizes and rejects malformed or conflicting metadata", async () => {
  const { parseUpdateManifest, serializeUpdateManifest, mergeUpdateManifests } =
    await import("../../scripts/lib/update-manifest.ts");
  const raw = (value) =>
    `version: 0.2.0\nfiles:\n  - url: app.AppImage\n    sha512: hash\n    size: 1000000\n${value === undefined ? "" : `    blockMapSize: ${value}\n`}releaseDate: '2026-12-13T00:00:00Z'\n`;
  const parse = (value) => parseUpdateManifest(raw(value), "latest-linux.yml", "linux");
  for (const value of [268880, 261203, undefined]) {
    const manifest = parse(value);
    assert.equal(manifest.files[0].blockMapSize, value);
    assert.deepEqual(
      parseUpdateManifest(
        serializeUpdateManifest(manifest, { platformLabel: "linux" }),
        "roundtrip.yml",
        "linux",
      ),
      manifest,
    );
  }
  for (const value of [0, -1, 1.5, "NaN", "", "9007199254740992", "'123'"]) {
    assert.throws(() => parse(value), /blockMapSize/);
  }
  assert.throws(
    () => parseUpdateManifest("    blockMapSize: 123\n" + raw(), "orphan.yml", "linux"),
    /blockMapSize/,
  );
  assert.throws(
    () => mergeUpdateManifests(parse(268880), parse(261203), "linux"),
    /conflicting file/,
  );
  assert.throws(() => mergeUpdateManifests(parse(268880), parse(), "linux"), /conflicting file/);
});

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-12-31T12:00:00Z");
function nightlyRun({
  eventName = "schedule",
  releases = [
    {
      tagName: "v0.15.0",
      isDraft: false,
      isPrerelease: false,
      publishedAt: "2026-12-30T08:00:00Z",
    },
    {
      tagName: "v0.16.0-nightly.20261230.40",
      isDraft: false,
      isPrerelease: true,
      publishedAt: new Date(now - 7 * HOUR).toISOString(),
    },
  ],
  comparison = "ahead",
  ci = { status: "completed", conclusion: "success" },
  inputs = {},
} = {}) {
  const f = fixture();
  const calls = [];
  f.context.eventName = eventName;
  f.github.graphql = async () => {
    calls.push("graphql");
    return {
      repository: {
        releases: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: releases },
      },
    };
  };
  f.github.rest.repos.compareCommitsWithBasehead = async () => ({
    data: { status: comparison, behind_by: 0 },
  });
  f.github.rest.actions.listWorkflowRuns = async () => ({
    data: { workflow_runs: [{ head_sha: sha, html_url: "https://example.test/ci", ...ci }] },
  });
  return {
    calls,
    input: {
      github: f.github,
      context: f.context,
      core: { info() {}, notice() {}, warning() {} },
      now,
      inputs: { runNumber: "57", ...inputs },
    },
  };
}

test("#1290/AC-1 a due scheduled run resolves the next nightly on green push CI", async () => {
  const result = await resolveReleaseRun(nightlyRun().input);
  assert.deepEqual(result, {
    due: true,
    channel: "nightly",
    version: "0.16.0-nightly.20261231.57",
    expectedSha: sha,
    publish: true,
    ...releaseFlags("0.16.0-nightly.20261231.57"),
    macApp: "Ahrena Code (Nightly).app",
  });
});

test("#1290/AC-1 a manual dispatch with the nightly channel resolves the same nightly", async () => {
  const run = nightlyRun({ eventName: "workflow_dispatch", inputs: { channel: "nightly" } });
  assert.equal((await resolveReleaseRun(run.input)).version, "0.16.0-nightly.20261231.57");
  const pinned = nightlyRun({
    eventName: "workflow_dispatch",
    inputs: { channel: "nightly", version: "0.16.0" },
  });
  await assert.rejects(resolveReleaseRun(pinned.input), /resolves its own version/);
});

test("#1290/AC-1 the nightly base is the minor after the newest stable, never below a shipped nightly", async () => {
  const fresh = nightlyRun({
    releases: [
      {
        tagName: "v0.15.0",
        isDraft: false,
        isPrerelease: false,
        publishedAt: "2026-12-30T08:00:00Z",
      },
      {
        tagName: "v0.14.0",
        isDraft: false,
        isPrerelease: false,
        publishedAt: "2026-12-29T08:00:00Z",
      },
      { tagName: "v0.17.0", isDraft: true, isPrerelease: false, publishedAt: null },
    ],
  });
  assert.equal((await resolveReleaseRun(fresh.input)).version, "0.16.0-nightly.20261231.57");
  const ahead = nightlyRun({
    releases: [
      {
        tagName: "v0.14.0",
        isDraft: false,
        isPrerelease: false,
        publishedAt: "2026-12-29T08:00:00Z",
      },
      {
        tagName: "v0.16.0-nightly.20261230.40",
        isDraft: false,
        isPrerelease: true,
        publishedAt: new Date(now - 7 * HOUR).toISOString(),
      },
    ],
  });
  assert.equal((await resolveReleaseRun(ahead.input)).version, "0.16.0-nightly.20261231.57");
});

test("#1290/AC-1 a nightly is not due without new commits on main or within six hours of the last", async () => {
  for (const run of [
    nightlyRun({ comparison: "identical" }),
    nightlyRun({
      releases: [
        {
          tagName: "v0.15.0",
          isDraft: false,
          isPrerelease: false,
          publishedAt: "2026-12-30T08:00:00Z",
        },
        {
          tagName: "v0.16.0-nightly.20261231.50",
          isDraft: false,
          isPrerelease: true,
          publishedAt: new Date(now - 2 * HOUR).toISOString(),
        },
      ],
    }),
  ])
    assert.deepEqual(await resolveReleaseRun(run.input), { due: false, channel: "nightly" });
});

test("#1290/AC-1 a nightly requires green push CI on the commit it builds", async () => {
  for (const ci of [
    { status: "in_progress", conclusion: null },
    { status: "completed", conclusion: "failure" },
  ]) {
    assert.deepEqual(await resolveReleaseRun(nightlyRun({ ci }).input), {
      due: false,
      channel: "nightly",
    });
    const dispatched = nightlyRun({
      ci,
      eventName: "workflow_dispatch",
      inputs: { channel: "nightly" },
    });
    await assert.rejects(resolveReleaseRun(dispatched.input), /push CI/);
  }
});

test("#1290/AC-1 the manual stable path keeps its numeric version and approved SHA gate", async () => {
  const stable = nightlyRun({
    eventName: "workflow_dispatch",
    inputs: { version: "0.2.0", expectedSha: sha, publish: "true" },
  });
  assert.deepEqual(await resolveReleaseRun(stable.input), {
    due: true,
    channel: "stable",
    version: "0.2.0",
    expectedSha: sha,
    publish: true,
    prerelease: false,
    makeLatest: true,
    macApp: "Ahrena Code.app",
  });
  const candidate = nightlyRun({
    eventName: "workflow_dispatch",
    inputs: { channel: "stable", version: "0.2.0", expectedSha: sha, publish: "false" },
  });
  assert.equal((await resolveReleaseRun(candidate.input)).publish, false);
  for (const inputs of [
    { version: "0.16.0-nightly.20261231.57", expectedSha: sha },
    { version: "0.2.0", expectedSha: "b".repeat(40) },
    { version: "0.2.0" },
  ])
    await assert.rejects(
      resolveReleaseRun(nightlyRun({ eventName: "workflow_dispatch", inputs }).input),
    );
});

test("#1290/AC-4 PAUSE_NIGHTLY=true skips scheduled runs only", async () => {
  const paused = nightlyRun({ inputs: { pauseNightly: "true" } });
  assert.deepEqual(await resolveReleaseRun(paused.input), { due: false, channel: "nightly" });
  assert.deepEqual(paused.calls, []);
  const manual = nightlyRun({
    eventName: "workflow_dispatch",
    inputs: { channel: "nightly", pauseNightly: "true" },
  });
  assert.equal((await resolveReleaseRun(manual.input)).due, true);
});

test("#1290/AC-2 a nightly is a pre-release never marked latest; stable is latest", () => {
  assert.deepEqual(releaseFlags("0.16.0-nightly.20261231.57"), {
    prerelease: true,
    makeLatest: false,
  });
  assert.deepEqual(releaseFlags("0.15.0"), { prerelease: false, makeLatest: true });
  assert.equal(macAppBundle("0.16.0-nightly.20261231.57"), "Ahrena Code (Nightly).app");
  assert.equal(macAppBundle("0.15.0"), "Ahrena Code.app");
});

function workflowJobs() {
  const body = fs
    .readFileSync(path.join(__dirname, "../workflows/ahrena-release.yml"), "utf8")
    .split(/^jobs:\n/m);
  const found = {};
  for (const block of body[1].split(/^(?=  [\w-]+:\n)/m)) {
    const name = /^  ([\w-]+):\n/.exec(block)?.[1];
    if (name) found[name] = block;
  }
  return { head: body[0], jobs: found };
}

test("#1290/AC-1 the release workflow runs on a schedule and builds only a due run", () => {
  const { head, jobs } = workflowJobs();
  assert.match(head, /^  schedule:\n    - cron: /m);
  assert.match(head, /^      channel:\n/m);
  for (const [name, block] of Object.entries(jobs)) {
    if (name === "preflight") continue;
    assert.match(block, /needs\.preflight\.outputs\.due == 'true'/, name);
    assert.doesNotMatch(block, /inputs\.(version|expected_sha|publish)\b/, name);
  }
});

test("#1290/AC-2 the nightly runs the stable lanes and publishes a pre-release that is not latest", () => {
  const { jobs } = workflowJobs();
  for (const lane of [
    "vpn-engine",
    "vpn-client",
    "vpn-sign",
    "vpn-helper",
    "macos",
    "memory-arm",
    "desktop",
    "memory-smoke",
    "publish",
  ])
    assert.ok(jobs[lane], lane);
  assert.doesNotMatch(jobs.publish, /--latest(?!=)/);
  assert.match(jobs.publish, /--prerelease="\$PRERELEASE"/);
  assert.match(jobs.publish, /--latest="\$MAKE_LATEST"/);
  assert.match(jobs.publish, /environment: release/);
});

test("#1290/AC-3 every lane uploads the nightly feeds beside the stable ones", () => {
  const { jobs } = workflowJobs();
  for (const lane of ["macos", "desktop"]) {
    assert.match(jobs[lane], /release-candidate\/latest\*\.yml/, lane);
    assert.match(jobs[lane], /release-candidate\/nightly\*\.yml/, lane);
  }
  assert.match(jobs["update-feed"], /update-feed nightly\.json/);
});

test("#1290/AC-1 a manual nightly can set its base above the newest stable, and only there", async () => {
  const releases = [
    {
      tagName: "v0.14.0",
      isDraft: false,
      isPrerelease: false,
      publishedAt: "2026-12-29T08:00:00Z",
    },
    {
      tagName: "v0.15.0-nightly.20261230.40",
      isDraft: false,
      isPrerelease: true,
      publishedAt: new Date(now - 7 * HOUR).toISOString(),
    },
  ];
  const manual = (nightlyBase) =>
    nightlyRun({
      releases,
      eventName: "workflow_dispatch",
      inputs: { channel: "nightly", nightlyBase },
    }).input;
  assert.equal((await resolveReleaseRun(manual("0.16.0"))).version, "0.16.0-nightly.20261231.57");
  for (const [base, reason] of [
    ["0.16", /0\.MINOR\.PATCH/],
    ["0.16.0-nightly.1", /0\.MINOR\.PATCH/],
    ["0.14.0", /newest stable/],
    ["0.14.9", /shipped nightly/],
  ])
    await assert.rejects(resolveReleaseRun(manual(base)), reason);
  const below = nightlyRun({
    releases: [releases[0], { ...releases[1], tagName: "v0.17.0-nightly.20261230.40" }],
    eventName: "workflow_dispatch",
    inputs: { channel: "nightly", nightlyBase: "0.16.0" },
  });
  await assert.rejects(resolveReleaseRun(below.input), /shipped nightly/);
  const scheduled = nightlyRun({
    releases: [releases[0], { ...releases[1], tagName: "v0.16.0-nightly.20261230.40" }],
  });
  assert.equal((await resolveReleaseRun(scheduled.input)).version, "0.16.0-nightly.20261231.57");
  const stable = nightlyRun({
    eventName: "workflow_dispatch",
    inputs: { version: "0.2.0", expectedSha: sha, nightlyBase: "0.16.0" },
  });
  await assert.rejects(resolveReleaseRun(stable.input), /nightly_base/);
});

test("#1290/AC-1 the workflow passes nightly_base to the resolver", () => {
  const { head, jobs } = workflowJobs();
  assert.match(head, /^      nightly_base:\n/m);
  assert.match(jobs.preflight, /NIGHTLY_BASE: \$\{\{ inputs\.nightly_base \}\}/);
  assert.match(jobs.preflight, /nightlyBase: env\.NIGHTLY_BASE/);
});

function npmFixture(view) {
  const notices = [];
  const calls = [];
  return {
    notices,
    calls,
    core: { notice: (message) => notices.push(message) },
    exec: {
      getExecOutput: async (command, args, options) => {
        calls.push({ command, args, options });
        return { stdout: "", stderr: "", exitCode: 0, ...view };
      },
    },
  };
}

test("#1295/AC-1 trusted publishing needs npm 11.5.1 or newer", () => {
  const { npmSupportsTrustedPublishing } = require("./ahrena-release.cjs");
  for (const version of ["11.5.1", "11.6.0", "12.0.0", "11.10.2\n"])
    assert.equal(npmSupportsTrustedPublishing(version), true, version);
  for (const version of ["11.5.0", "11.4.9", "10.9.2", "", "not a version"])
    assert.equal(npmSupportsTrustedPublishing(version), false, version);
});

test("#1295/AC-2 a nightly publishes under the nightly dist-tag and a stable under latest", async () => {
  const { planNpmPublish } = require("./ahrena-release.cjs");
  const missing = { exitCode: 1, stderr: "npm error code E404\nnpm error 404 No match found" };
  const nightly = npmFixture(missing);
  assert.deepEqual(
    await planNpmPublish({ version: "0.16.0-nightly.20261231.57", channel: "nightly", ...nightly }),
    { skip: false, tag: "nightly" },
  );
  assert.deepEqual(nightly.calls[0].args, [
    "view",
    "@ahrena/code@0.16.0-nightly.20261231.57",
    "version",
  ]);
  const stable = npmFixture({ stdout: "" });
  assert.deepEqual(await planNpmPublish({ version: "0.16.0", channel: "stable", ...stable }), {
    skip: false,
    tag: "latest",
  });
  assert.deepEqual(stable.notices, []);
  await assert.rejects(
    planNpmPublish({ version: "0.16.0", channel: "nightly", ...npmFixture({}) }),
    /dist-tag/,
  );
});

test("#1295/AC-2 a version already on npm is skipped with a notice; other lookup errors fail", async () => {
  const { planNpmPublish } = require("./ahrena-release.cjs");
  const published = npmFixture({ stdout: "0.16.0\n" });
  assert.deepEqual(await planNpmPublish({ version: "0.16.0", channel: "stable", ...published }), {
    skip: true,
    tag: "latest",
  });
  assert.match(published.notices[0], /@ahrena\/code@0\.16\.0 is already on npm/);
  await assert.rejects(
    planNpmPublish({
      version: "0.16.0",
      channel: "stable",
      ...npmFixture({ exitCode: 1, stderr: "npm error code ETIMEDOUT" }),
    }),
    /npm view/,
  );
});

test("#1295/AC-1 npm-publish runs after the GitHub release, behind NPM_PUBLISH, with OIDC and no token", () => {
  const { jobs } = workflowJobs();
  const publish = jobs["npm-publish"];
  assert.ok(publish, "npm-publish job");
  assert.match(publish, /^    needs: \[preflight, publish, npm-launcher\]$/m);
  assert.match(publish, /vars\.NPM_PUBLISH == 'true'/);
  assert.match(publish, /needs\.publish\.result == 'success'/);
  assert.match(publish, /needs\.preflight\.outputs\.publish == 'true'/);
  assert.match(publish, /^    environment: release$/m);
  assert.match(publish, /^    timeout-minutes: \d+$/m);
  assert.match(
    publish,
    /^    permissions:\n      contents: read\n      id-token: write\n    [a-z]/m,
  );
  assert.doesNotMatch(publish, /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN|registry-url/);
  assert.match(publish, /npmSupportsTrustedPublishing/);
  assert.match(publish, /npm install -g --ignore-scripts npm@11\.\d+\.\d+$/m);
  assert.match(publish, /planNpmPublish/);
  assert.match(publish, /if: steps\.plan\.outputs\.skip == 'false'/);
  assert.match(publish, /npm publish "[^"]*ahrena-code\.tgz" --access public --tag "\$NPM_TAG"/);

  const launcher = jobs["npm-launcher"];
  assert.ok(launcher, "npm-launcher job");
  assert.match(launcher, /vars\.NPM_PUBLISH == 'true'/);
  assert.match(launcher, /^    permissions:\n      contents: read\n    [a-z]/m);
  assert.doesNotMatch(launcher, /environment:|secrets\.|id-token/);
  assert.match(
    launcher,
    /node scripts\/build-npm-launcher\.ts --version "\$RELEASE_VERSION" --output-dir/,
  );
});
