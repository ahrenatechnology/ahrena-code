const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { shouldReleaseNightly, assertNightlyOrder } = require("./check-nightly-release.cjs");

const STABLE_VERSION = /^0\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const NIGHTLY_VERSION = /^0\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-nightly\.\d{8}\.[1-9][0-9]*$/;

// The desktop packager names the feeds and the bundle from the same suffix.
const updateChannelOf = (version) => (NIGHTLY_VERSION.test(version) ? "nightly" : "latest");
const releaseFlags = (version) => {
  const nightly = updateChannelOf(version) === "nightly";
  return { prerelease: nightly, makeLatest: !nightly };
};
const macAppBundle = (version) =>
  updateChannelOf(version) === "nightly" ? "Ahrena Code (Nightly).app" : "Ahrena Code.app";

async function readProtectedMain({ github, context, version, expectedSha, channel = "stable" }) {
  if (
    context.repo.owner !== "ahrenatechnology" ||
    context.repo.repo !== "ahrena-code" ||
    context.ref !== "refs/heads/main"
  ) {
    throw new Error("Ahrena candidates must run from ahrenatechnology/ahrena-code main.");
  }
  if (channel === "nightly" ? !NIGHTLY_VERSION.test(version) : !STABLE_VERSION.test(version)) {
    throw new Error(
      channel === "nightly"
        ? "A nightly version is 0.MINOR.PATCH-nightly.YYYYMMDD.N."
        : "Use a numeric 0.MINOR.PATCH version without suffixes.",
    );
  }
  if (!/^[a-f0-9]{40}$/.test(expectedSha) || expectedSha !== context.sha) {
    throw new Error("The dispatched commit differs from the approved source SHA.");
  }
  const { data: branch } = await github.rest.repos.getBranch({ ...context.repo, branch: "main" });
  if (!branch.protected) {
    throw new Error("Main must remain protected and point to the approved source SHA.");
  }
  return branch;
}

async function assertCandidateSource(input) {
  const branch = await readProtectedMain(input);
  if (branch.commit.sha !== input.expectedSha) {
    throw new Error("Main must remain protected and point to the approved source SHA.");
  }
  return assertUnreleased(input);
}

async function assertPublishSource(input) {
  const { github, context, expectedSha } = input;
  const branch = await readProtectedMain(input);
  if (branch.commit.sha !== expectedSha) {
    const { data: comparison } = await github.rest.repos.compareCommitsWithBasehead({
      ...context.repo,
      basehead: `${expectedSha}...${branch.commit.sha}`,
      per_page: 1,
    });
    if (comparison.status !== "ahead" || comparison.behind_by !== 0) {
      throw new Error("The approved source SHA is no longer an ancestor of protected main.");
    }
  }
  return assertUnreleased(input);
}

async function readPushCi({ github, context, expectedSha }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo,
    workflow_id: "ci.yml",
    event: "push",
    head_sha: expectedSha,
    per_page: 1,
  });
  const ci = data.workflow_runs[0];
  const green =
    ci && ci.head_sha === expectedSha && ci.status === "completed" && ci.conclusion === "success";
  return green ? ci : undefined;
}

async function assertUnreleased({ github, context, version, expectedSha }) {
  const ci = await readPushCi({ github, context, expectedSha });
  if (!ci) {
    throw new Error("The latest push CI for the approved source must complete successfully.");
  }
  for (const lookup of [
    () => github.rest.git.getRef({ ...context.repo, ref: `tags/v${version}` }),
    () => github.rest.repos.getReleaseByTag({ ...context.repo, tag: `v${version}` }),
  ]) {
    try {
      await lookup();
    } catch (error) {
      if (error.status === 404) continue;
      throw error;
    }
    throw new Error(`Version ${version} already has a tag or release; do not reuse it.`);
  }
  return {
    version,
    sourceCommit: expectedSha,
    ciRunUrl: ci.html_url,
    workflowRunId: context.runId,
  };
}

const RELEASES_QUERY = `
  query ($owner: String!, $repo: String!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      releases(first: 100, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
        pageInfo { hasNextPage endCursor }
        nodes { tagName isDraft isPrerelease publishedAt }
      }
    }
  }
`;

const compareCores = (left, right) =>
  left[0] - right[0] || left[1] - right[1] || left[2] - right[2];

// The minor after the newest published stable, never below a nightly already shipped: stable
// promotes a tested nightly, so the nightly line runs one minor ahead of stable. A manual run may
// set the base itself, above the newest stable and not below the newest shipped nightly.
async function resolveNightlyBase({ github, context, requested }) {
  let stable = [0, 0, 0];
  let nightly = [0, 0, 0];
  let cursor = null;
  do {
    const { repository } = await github.graphql(RELEASES_QUERY, { ...context.repo, cursor });
    for (const release of repository.releases.nodes) {
      if (release.isDraft || !release.publishedAt) continue;
      const version = release.tagName.replace(/^v/, "");
      const core = version.split(/[-+]/)[0].split(".").map(Number);
      if (STABLE_VERSION.test(version) && compareCores(core, stable) > 0) stable = core;
      if (NIGHTLY_VERSION.test(version) && compareCores(core, nightly) > 0) nightly = core;
    }
    const { pageInfo } = repository.releases;
    cursor = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (cursor);
  if (requested) {
    if (!STABLE_VERSION.test(requested))
      throw new Error("nightly_base must be a numeric 0.MINOR.PATCH version.");
    const base = requested.split(".").map(Number);
    if (compareCores(base, stable) <= 0)
      throw new Error(`nightly_base must be above the newest stable ${stable.join(".")}.`);
    if (compareCores(base, nightly) < 0)
      throw new Error(
        `nightly_base is below the newest shipped nightly base ${nightly.join(".")}.`,
      );
    return requested;
  }
  const next = [0, stable[1] + 1, 0];
  return (compareCores(nightly, next) > 0 ? nightly : next).join(".");
}

async function resolveNightlyRun({ github, context, core, now, inputs }) {
  const scheduled = context.eventName === "schedule";
  const skip = { due: false, channel: "nightly" };
  if (scheduled && inputs.pauseNightly === "true") {
    core.notice("PAUSE_NIGHTLY is true. Skipping the scheduled nightly.");
    return skip;
  }
  if (scheduled && inputs.nightlyBase) {
    throw new Error("nightly_base applies to a manual nightly dispatch only.");
  }
  if (inputs.version) {
    throw new Error("A nightly resolves its own version; leave the version input empty.");
  }
  if (inputs.expectedSha && inputs.expectedSha !== context.sha) {
    throw new Error("The dispatched commit differs from the approved source SHA.");
  }
  if (!(await shouldReleaseNightly({ github, context, core, now }))) return skip;
  if (!(await readPushCi({ github, context, expectedSha: context.sha }))) {
    if (!scheduled) {
      throw new Error("The latest push CI for the nightly commit must complete successfully.");
    }
    core.notice("Push CI on this commit is not green yet. Skipping this tick.");
    return skip;
  }
  const date = new Date(now).toISOString().slice(0, 10).replaceAll("-", "");
  const version = `${await resolveNightlyBase({ github, context, requested: inputs.nightlyBase })}-nightly.${date}.${Number(inputs.runNumber)}`;
  await assertNightlyOrder({ github, context, tag: `v${version}` });
  await assertPublishSource({
    github,
    context,
    version,
    expectedSha: context.sha,
    channel: "nightly",
  });
  return { due: true, channel: "nightly", version, expectedSha: context.sha, publish: true };
}

// Scheduled runs are nightlies; a dispatch is stable unless it picks the nightly channel.
async function resolveReleaseRun(input) {
  const { context, inputs } = input;
  const channel = context.eventName === "schedule" ? "nightly" : inputs.channel || "stable";
  let run;
  if (channel === "nightly") {
    run = await resolveNightlyRun(input);
    if (!run.due) return run;
  } else if (channel === "stable") {
    const { version, expectedSha } = inputs;
    if (inputs.nightlyBase) throw new Error("nightly_base applies to the nightly channel only.");
    await assertCandidateSource({ ...input, version, expectedSha });
    const publish = inputs.publish === true || inputs.publish === "true";
    run = { due: true, channel, version, expectedSha, publish };
  } else {
    throw new Error(`Unsupported release channel: ${channel}`);
  }
  return { ...run, ...releaseFlags(run.version), macApp: macAppBundle(run.version) };
}

const NPM_PACKAGE = "@ahrena/code";
// npm trusted publishing (OIDC from the workflow, no stored token) starts at npm 11.5.1.
const TRUSTED_PUBLISHING_NPM = [11, 5, 1];
const npmSupportsTrustedPublishing = (version) => {
  const core = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim());
  return Boolean(core) && compareCores(core.slice(1).map(Number), TRUSTED_PUBLISHING_NPM) >= 0;
};

// The dist-tag follows the release channel; a version already on npm is never published again.
async function planNpmPublish({ version, channel, core, exec }) {
  const tag = updateChannelOf(version);
  if (tag !== (channel === "nightly" ? "nightly" : "latest")) {
    throw new Error(`Version ${version} does not match the ${channel} dist-tag.`);
  }
  const { exitCode, stdout, stderr } = await exec.getExecOutput(
    "npm",
    ["view", `${NPM_PACKAGE}@${version}`, "version"],
    { ignoreReturnCode: true, silent: true },
  );
  if (exitCode !== 0 && !/\bE404\b/.test(stderr)) {
    throw new Error(`npm view exited with code ${exitCode}.`);
  }
  if (exitCode === 0 && stdout.trim() === version) {
    core.notice(`${NPM_PACKAGE}@${version} is already on npm. Skipping the publish.`);
    return { skip: true, tag };
  }
  return { skip: false, tag };
}

async function recordArtifacts(directory, platform, arch, env = process.env) {
  const { parseUpdateManifest, serializeUpdateManifest } =
    await import("../../scripts/lib/update-manifest.ts");
  const channel = updateChannelOf(env.RELEASE_VERSION);
  for (const name of fs
    .readdirSync(directory)
    .filter((name) => /^(latest|nightly).*\.yml$/.test(name))) {
    if (!name.startsWith(channel))
      throw new Error(`Unexpected updater feed ${name} for a ${channel} cut.`);
    const file = path.join(directory, name);
    const manifest = parseUpdateManifest(fs.readFileSync(file, "utf8"), file, platform);
    if (manifest.version !== env.RELEASE_VERSION)
      throw new Error("Updater version differs from candidate.");
    const files = manifest.files.map((entry) => {
      if (path.basename(entry.url) !== entry.url)
        throw new Error("Updater artifact must be a local filename.");
      const bytes = fs.readFileSync(path.join(directory, entry.url));
      return {
        ...entry,
        size: bytes.length,
        sha512: crypto.createHash("sha512").update(bytes).digest("base64"),
      };
    });
    const extras = { ...manifest.extras };
    if (typeof extras.path === "string") {
      const primary = files.find((entry) => entry.url === extras.path);
      if (!primary) throw new Error("Updater primary artifact is missing.");
      extras.sha512 = primary.sha512;
      if ("size" in extras) extras.size = primary.size;
    }
    fs.writeFileSync(
      file,
      serializeUpdateManifest({ ...manifest, files, extras }, { platformLabel: platform }),
    );
  }
  const names = fs
    .readdirSync(directory)
    .filter(
      (name) =>
        /\.(dmg|zip|exe|deb|AppImage|tar\.gz|blockmap)$/.test(name) ||
        /^(latest|nightly).*\.yml$/.test(name),
    )
    .sort();
  if (!names.length) throw new Error("No candidate artifacts were produced.");
  const files = names.map((name) => {
    const bytes = fs.readFileSync(path.join(directory, name));
    return {
      name,
      size: bytes.length,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    };
  });
  fs.writeFileSync(
    path.join(directory, "RELEASE_MANIFEST.json"),
    JSON.stringify(
      {
        version: env.RELEASE_VERSION,
        sourceCommit: env.GITHUB_SHA,
        workflowRunUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
        runAttempt: env.GITHUB_RUN_ATTEMPT,
        platform,
        arch,
        files,
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(directory, "SHA256SUMS"),
    files.map((file) => `${file.sha256}  ${file.name}`).join("\n") + "\n",
  );
}

module.exports = {
  assertCandidateSource,
  assertPublishSource,
  macAppBundle,
  npmSupportsTrustedPublishing,
  planNpmPublish,
  recordArtifacts,
  releaseFlags,
  resolveReleaseRun,
  updateChannelOf,
};
if (require.main === module) {
  recordArtifacts(...process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
