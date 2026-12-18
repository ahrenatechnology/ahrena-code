const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { assertCandidateSource, recordArtifacts } = require("./ahrena-release.cjs");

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
  const result = await assertCandidateSource({ ...input, allowMainToAdvance: true });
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
    await assert.rejects(
      assertCandidateSource({ ...input, allowMainToAdvance: true }),
      /no longer an ancestor/,
    );
  }
  const input = fixture();
  input.github.rest.repos.getBranch = async () => ({ data: { protected: false, commit: { sha } } });
  await assert.rejects(assertCandidateSource({ ...input, allowMainToAdvance: true }), /Main must/);
  const missing = fixture();
  missing.github.rest.repos.getBranch = async () => ({
    data: { protected: true, commit: { sha: head } },
  });
  missing.github.rest.repos.compareCommitsWithBasehead = async () => {
    throw Object.assign(new Error("No common ancestor"), { status: 404 });
  };
  await assert.rejects(
    assertCandidateSource({ ...missing, allowMainToAdvance: true }),
    /No common ancestor/,
  );
  await assert.rejects(
    assertCandidateSource({ ...fixture(), expectedSha: "b".repeat(40), allowMainToAdvance: true }),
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
