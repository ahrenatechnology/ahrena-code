const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

async function readProtectedMain({ github, context, version, expectedSha }) {
  if (
    context.repo.owner !== "ahrenatechnology" ||
    context.repo.repo !== "ahrena-code" ||
    context.ref !== "refs/heads/main"
  ) {
    throw new Error("Ahrena candidates must run from ahrenatechnology/ahrena-code main.");
  }
  if (!/^0\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version)) {
    throw new Error("Use a numeric 0.MINOR.PATCH version without suffixes.");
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

async function assertUnreleased({ github, context, version, expectedSha }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo,
    workflow_id: "ci.yml",
    event: "push",
    head_sha: expectedSha,
    per_page: 1,
  });
  const ci = data.workflow_runs[0];
  if (
    !ci ||
    ci.head_sha !== expectedSha ||
    ci.status !== "completed" ||
    ci.conclusion !== "success"
  ) {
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

async function recordArtifacts(directory, platform, arch, env = process.env) {
  const { parseUpdateManifest, serializeUpdateManifest } =
    await import("../../scripts/lib/update-manifest.ts");
  for (const name of fs.readdirSync(directory).filter((name) => /^latest.*\.yml$/.test(name))) {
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
        /\.(dmg|zip|exe|deb|AppImage|tar\.gz|blockmap)$/.test(name) || /^latest.*\.yml$/.test(name),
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

module.exports = { assertCandidateSource, assertPublishSource, recordArtifacts };
if (require.main === module) {
  recordArtifacts(...process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
