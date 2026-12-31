const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { updateChannelOf } = require("./ahrena-release.cjs");

const digest = (bytes, algorithm = "sha256") =>
  crypto
    .createHash(algorithm)
    .update(bytes)
    .digest(algorithm === "sha512" ? "base64" : "hex");
function manifests(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) throw new Error("Artifact symlinks are not allowed.");
    const file = path.join(directory, entry.name);
    return entry.isDirectory()
      ? manifests(file)
      : entry.name === "RELEASE_MANIFEST.json"
        ? [file]
        : [];
  });
}

async function assembleRelease(input, output, env = process.env) {
  const { parseUpdateManifest, mergeUpdateManifests, serializeUpdateManifest } =
    await import("../../scripts/lib/update-manifest.ts");
  const expected = new Set([
    "mac-arm64-desktop",
    "mac-x64-desktop",
    "win-arm64-desktop",
    "win-x64-desktop",
    "linux-arm64-desktop",
    "linux-x64-desktop",
    "linux-arm64-cli",
    "linux-x64-cli",
  ]);
  const channel = updateChannelOf(env.RELEASE_VERSION);
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  const sources = [];
  fs.mkdirSync(output);
  for (const file of manifests(input)) {
    const source = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      source.version !== env.RELEASE_VERSION ||
      source.sourceCommit !== env.GITHUB_SHA ||
      source.workflowRunUrl !== runUrl
    )
      throw new Error("Artifact provenance differs from the approved run.");
    const kind = source.files.some((entry) => entry.name.endsWith(".tar.gz")) ? "cli" : "desktop";
    const lane = `${source.platform}-${source.arch}-${kind}`;
    if (!expected.delete(lane)) throw new Error(`Unexpected or duplicate artifact lane: ${lane}`);
    const required =
      kind === "cli"
        ? [".tar.gz"]
        : source.platform === "mac"
          ? [".dmg", ".zip", ".yml"]
          : source.platform === "win"
            ? [".exe", ".yml"]
            : [".AppImage", ".yml"];
    if (required.some((suffix) => !source.files.some((entry) => entry.name.endsWith(suffix))))
      throw new Error(`Incomplete payload for ${lane}`);
    for (const entry of source.files) {
      if (path.basename(entry.name) !== entry.name || entry.name.includes("\\"))
        throw new Error("Invalid artifact filename.");
      const from = path.join(path.dirname(file), entry.name);
      if (!fs.lstatSync(from).isFile()) throw new Error("Artifact must be a regular file.");
      const bytes = fs.readFileSync(from);
      if (bytes.length !== entry.size || digest(bytes) !== entry.sha256)
        throw new Error(`Artifact checksum mismatch: ${entry.name}`);
      let name = entry.name;
      if (name.endsWith(".yml")) {
        if (!name.startsWith(channel))
          throw new Error(`Unexpected updater feed ${name} for a ${channel} cut.`);
        if (source.platform === "mac")
          name = source.arch === "arm64" ? `${channel}-mac.yml` : `${channel}-mac-x64.yml`;
        else if (source.platform === "win") name = `${channel}-win-${source.arch}.yml`;
        else name = source.arch === "arm64" ? `${channel}-linux-arm64.yml` : `${channel}-linux.yml`;
      }
      const destination = path.join(output, name);
      if (fs.existsSync(destination) && digest(fs.readFileSync(destination)) !== digest(bytes))
        throw new Error(`Artifact name collision: ${name}`);
      fs.writeFileSync(destination, bytes);
    }
    fs.copyFileSync(file, path.join(output, `provenance-${lane}.json`));
    sources.push(source);
  }
  if (expected.size) throw new Error(`Missing artifact lanes: ${[...expected].join(", ")}`);
  for (const [platform, primary, secondary, destination] of [
    ["mac", `${channel}-mac.yml`, `${channel}-mac-x64.yml`, `${channel}-mac.yml`],
    ["win", `${channel}-win-x64.yml`, `${channel}-win-arm64.yml`, `${channel}.yml`],
  ]) {
    const read = (name) =>
      parseUpdateManifest(fs.readFileSync(path.join(output, name), "utf8"), name, platform);
    fs.writeFileSync(
      path.join(output, destination),
      serializeUpdateManifest(mergeUpdateManifests(read(primary), read(secondary), platform), {
        platformLabel: platform,
      }),
    );
    for (const name of [primary, secondary])
      if (name !== destination) fs.unlinkSync(path.join(output, name));
  }
  for (const name of fs.readdirSync(output).filter((name) => name.endsWith(".yml"))) {
    const manifest = parseUpdateManifest(
      fs.readFileSync(path.join(output, name), "utf8"),
      name,
      name,
    );
    if (manifest.version !== env.RELEASE_VERSION)
      throw new Error("Merged updater version mismatch.");
    for (const entry of manifest.files) {
      if (path.basename(entry.url) !== entry.url || entry.url.includes("\\"))
        throw new Error("Invalid updater filename.");
      const bytes = fs.readFileSync(path.join(output, entry.url));
      if (bytes.length !== entry.size || digest(bytes, "sha512") !== entry.sha512)
        throw new Error("Merged updater checksum mismatch.");
    }
  }
  const list = () =>
    fs
      .readdirSync(output)
      .sort()
      .map((name) => ({ name, sha256: digest(fs.readFileSync(path.join(output, name))) }));
  fs.writeFileSync(
    path.join(output, "RELEASE_MANIFEST.json"),
    JSON.stringify(
      {
        version: env.RELEASE_VERSION,
        sourceCommit: env.GITHUB_SHA,
        workflowRunUrl: runUrl,
        sources,
        files: list(),
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(output, "SHA256SUMS"),
    list()
      .map((file) => `${file.sha256}  ${file.name}`)
      .join("\n") + "\n",
  );
}

module.exports = { assembleRelease };
if (require.main === module)
  assembleRelease(...process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
