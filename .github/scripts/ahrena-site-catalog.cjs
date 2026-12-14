const { createHash } = require("node:crypto");
const { writeFile } = require("node:fs/promises");

const repository = "ahrenatechnology/ahrena-code";
const stableTag = /^v0\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function expectedInstallers(version) {
  return ["arm64", "x64"].flatMap((arch) => [
    { name: `Ahrena-Code-${version}-${arch}.dmg`, os: "mac", arch, format: "DMG" },
    { name: `Ahrena-Code-${version}-${arch}.exe`, os: "win", arch, format: "EXE" },
    {
      name: `Ahrena-Code-${version}-${arch === "x64" ? "amd64" : arch}.deb`,
      os: "linux",
      arch,
      format: "DEB",
    },
    {
      name: `Ahrena-Code-${arch === "x64" ? "x86_64" : arch}.AppImage`,
      os: "linux",
      arch,
      format: "AppImage",
    },
  ]);
}

function releaseCatalogEntry(release, assets, checksumBytes) {
  const version = release.tag_name.slice(1);
  const prefix = `https://github.com/${repository}/releases/download/${release.tag_name}/`;
  const sumsAsset = assets.find((asset) => asset.name === "SHA256SUMS");
  if (sumsAsset?.digest !== `sha256:${hash(checksumBytes)}`) {
    throw new Error(`Checksum manifest digest mismatch for ${release.tag_name}`);
  }
  const checksums = new Map();
  for (const line of checksumBytes.toString("utf8").trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64}) [ *](.+)$/.exec(line);
    if (!match || checksums.has(match[2]))
      throw new Error(`Invalid SHA256SUMS for ${release.tag_name}`);
    checksums.set(match[2], match[1]);
  }
  return {
    version,
    stable: true,
    assets: expectedInstallers(version).map(({ name, ...target }) => {
      const matches = assets.filter((asset) => asset.name === name);
      const asset = matches[0];
      const sha256 = checksums.get(name);
      if (
        matches.length !== 1 ||
        asset.state !== "uploaded" ||
        asset.size <= 0 ||
        !sha256 ||
        asset.digest !== `sha256:${sha256}` ||
        asset.browser_download_url !== prefix + name
      ) {
        throw new Error(`Missing or unverified installer: ${release.tag_name}/${name}`);
      }
      return { ...target, url: asset.browser_download_url, sha256, validated: true };
    }),
  };
}

async function syncReleaseCatalog({
  github,
  context,
  output = "docs/site/releases.json",
  fetchImpl = fetch,
}) {
  if (`${context.repo.owner}/${context.repo.repo}` !== repository)
    throw new Error("Unexpected repository");
  const releases = (
    await github.paginate(github.rest.repos.listReleases, { ...context.repo, per_page: 100 })
  )
    .filter((release) => !release.draft && !release.prerelease && stableTag.test(release.tag_name))
    .sort((a, b) => {
      const av = a.tag_name.slice(1).split(".").map(BigInt);
      const bv = b.tag_name.slice(1).split(".").map(BigInt);
      for (let i = 0; i < av.length; i++) if (av[i] !== bv[i]) return av[i] > bv[i] ? -1 : 1;
      return 0;
    });
  const catalog = [];
  for (const release of releases) {
    const assets = await github.paginate(github.rest.repos.listReleaseAssets, {
      ...context.repo,
      release_id: release.id,
      per_page: 100,
    });
    const checksumUrl = `https://github.com/${repository}/releases/download/${release.tag_name}/SHA256SUMS`;
    const manifests = assets.filter((asset) => asset.name === "SHA256SUMS");
    if (
      manifests.length !== 1 ||
      manifests[0].state !== "uploaded" ||
      manifests[0].browser_download_url !== checksumUrl ||
      manifests[0].size > 1024 * 1024
    ) {
      throw new Error(`Missing checksum manifest for ${release.tag_name}`);
    }
    const response = await fetchImpl(checksumUrl, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok)
      throw new Error(`Unable to read checksums for ${release.tag_name}: ${response.status}`);
    catalog.push(releaseCatalogEntry(release, assets, Buffer.from(await response.arrayBuffer())));
  }
  await writeFile(output, JSON.stringify({ releases: catalog }, null, 2) + "\n");
  return catalog;
}

module.exports = { syncReleaseCatalog, releaseCatalogEntry, expectedInstallers };
