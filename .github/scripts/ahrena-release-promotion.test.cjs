const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { recordArtifacts } = require("./ahrena-release.cjs");
const { assembleRelease } = require("./ahrena-release-promotion.cjs");
const baseEnv = {
  RELEASE_VERSION: "0.2.0",
  GITHUB_SHA: "a".repeat(40),
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_REPOSITORY: "ahrenatechnology/ahrena-code",
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
};
const env = baseEnv;

async function fixture(env = baseEnv, feed = "latest") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ahrena-promotion-"));
  const input = path.join(root, "input");
  fs.mkdirSync(input);
  for (const platform of ["mac", "win", "linux"])
    for (const arch of ["arm64", "x64"]) {
      const dir = path.join(input, `${platform}-${arch}`);
      fs.mkdirSync(dir);
      const suffixes =
        platform === "mac" ? ["zip", "dmg"] : [platform === "win" ? "exe" : "AppImage"];
      const names = suffixes.map((suffix) => `app-${platform}-${arch}.${suffix}`);
      for (const name of names) fs.writeFileSync(path.join(dir, name), name);
      const rows = names
        .map(
          (name) =>
            `  - url: ${name}\n    sha512: old\n    size: 1${platform === "linux" ? `\n    blockMapSize: ${arch === "x64" ? 268880 : 261203}` : ""}`,
        )
        .join("\n");
      fs.writeFileSync(
        path.join(dir, `${feed}.yml`),
        `version: ${env.RELEASE_VERSION}\nfiles:\n${rows}\npath: ${names[0]}\nsha512: old\nreleaseDate: '2026-12-13T00:00:00Z'\n`,
      );
      await recordArtifacts(dir, platform, arch, env);
      if (platform === "linux") {
        const cli = path.join(input, `cli-${arch}`);
        fs.mkdirSync(cli);
        fs.writeFileSync(
          path.join(cli, `t3-${env.RELEASE_VERSION}-linux-${arch}.tar.gz`),
          "archive",
        );
        await recordArtifacts(cli, platform, arch, env);
      }
    }
  return {
    root,
    input,
    output: path.join(root, "output"),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test("assembles all architectures and merged updater feeds from the exact run", async () => {
  const f = await fixture();
  try {
    await assembleRelease(f.input, f.output, env);
    const result = JSON.parse(fs.readFileSync(path.join(f.output, "RELEASE_MANIFEST.json")));
    assert.equal(result.sources.length, 8);
    assert.equal(result.sourceCommit, env.GITHUB_SHA);
    const mac = fs.readFileSync(path.join(f.output, "latest-mac.yml"), "utf8");
    assert.match(mac, /app-mac-arm64.zip/);
    assert.match(mac, /app-mac-x64.zip/);
    const win = fs.readFileSync(path.join(f.output, "latest.yml"), "utf8");
    assert.match(win, /app-win-arm64.exe/);
    assert.match(win, /app-win-x64.exe/);
    for (const [name, size] of [
      ["latest-linux.yml", 268880],
      ["latest-linux-arm64.yml", 261203],
    ]) {
      const linux = fs.readFileSync(path.join(f.output, name), "utf8");
      assert.match(linux, new RegExp(`blockMapSize: ${size}`));
      assert.ok(!linux.includes("sha512: old"));
    }
    for (const line of fs
      .readFileSync(path.join(f.output, "SHA256SUMS"), "utf8")
      .trim()
      .split("\n")) {
      const [hash, name] = line.split("  ");
      assert.equal(
        crypto
          .createHash("sha256")
          .update(fs.readFileSync(path.join(f.output, name)))
          .digest("hex"),
        hash,
      );
    }
  } finally {
    f.cleanup();
  }
});

for (const [field, value] of [
  ["sourceCommit", "b".repeat(40)],
  ["version", "0.2.1"],
  ["workflowRunUrl", "https://example.test/another-run"],
]) {
  test(`rejects mismatched ${field}`, async () => {
    const f = await fixture();
    try {
      const file = path.join(f.input, "mac-arm64", "RELEASE_MANIFEST.json");
      const manifest = JSON.parse(fs.readFileSync(file));
      manifest[field] = value;
      fs.writeFileSync(file, JSON.stringify(manifest));
      await assert.rejects(assembleRelease(f.input, f.output, env), /provenance/);
    } finally {
      f.cleanup();
    }
  });
}

test("rejects missing lanes, duplicate lanes and tampered artifact bytes", async () => {
  for (const mutation of [
    (f) => fs.rmSync(path.join(f.input, "cli-x64"), { recursive: true }),
    (f) =>
      fs.cpSync(path.join(f.input, "cli-x64"), path.join(f.input, "duplicate"), {
        recursive: true,
      }),
    (f) => fs.appendFileSync(path.join(f.input, "mac-arm64", "app-mac-arm64.dmg"), "tampered"),
  ]) {
    const f = await fixture();
    try {
      mutation(f);
      await assert.rejects(
        assembleRelease(f.input, f.output, env),
        /Missing artifact lanes|duplicate artifact lane|checksum mismatch/,
      );
    } finally {
      f.cleanup();
    }
  }
});

test("rejects artifact path traversal and symlinks", async () => {
  for (const mutation of [
    (f) => {
      const file = path.join(f.input, "cli-x64", "RELEASE_MANIFEST.json");
      const m = JSON.parse(fs.readFileSync(file));
      m.files[0].name = "../escape.tar.gz";
      fs.writeFileSync(file, JSON.stringify(m));
    },
    (f) => fs.symlinkSync(path.join(f.input, "cli-x64"), path.join(f.input, "linked")),
  ]) {
    const f = await fixture();
    try {
      mutation(f);
      await assert.rejects(
        assembleRelease(f.input, f.output, env),
        /Invalid artifact filename|symlinks/,
      );
    } finally {
      f.cleanup();
    }
  }
});

test("#1290/AC-3 a nightly carries nightly*.yml feeds for every lane and no latest*.yml", async () => {
  const nightlyEnv = { ...baseEnv, RELEASE_VERSION: "0.16.0-nightly.20261231.57" };
  const f = await fixture(nightlyEnv, "nightly");
  try {
    await assembleRelease(f.input, f.output, nightlyEnv);
    const feeds = fs.readdirSync(f.output).filter((name) => name.endsWith(".yml"));
    assert.deepEqual(feeds.sort(), [
      "nightly-linux-arm64.yml",
      "nightly-linux.yml",
      "nightly-mac.yml",
      "nightly.yml",
    ]);
    const win = fs.readFileSync(path.join(f.output, "nightly.yml"), "utf8");
    assert.match(win, /version: '?0\.16\.0-nightly\.20261231\.57'?\n/);
    assert.match(win, /app-win-arm64.exe/);
    assert.match(win, /app-win-x64.exe/);
    const result = JSON.parse(fs.readFileSync(path.join(f.output, "RELEASE_MANIFEST.json")));
    assert.equal(result.sources.length, 8);
  } finally {
    f.cleanup();
  }
});

test("#1290/AC-3 a stable cut never records a nightly feed, and a nightly never a latest one", async () => {
  const nightlyEnv = { ...baseEnv, RELEASE_VERSION: "0.16.0-nightly.20261231.57" };
  for (const [runEnv, feed] of [
    [baseEnv, "nightly"],
    [nightlyEnv, "latest"],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahrena-feed-"));
    try {
      fs.writeFileSync(path.join(dir, "app.exe"), "app");
      fs.writeFileSync(
        path.join(dir, `${feed}.yml`),
        `version: ${runEnv.RELEASE_VERSION}\nfiles:\n  - url: app.exe\n    sha512: old\n    size: 1\npath: app.exe\nsha512: old\nreleaseDate: '2026-12-13T00:00:00Z'\n`,
      );
      await assert.rejects(recordArtifacts(dir, "win", "x64", runEnv), /updater feed/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
