// Release bootstrap. Never execute the downloaded helper in a signing job.
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { macAppBundle } = require("./ahrena-release.cjs");

// oxlint-disable-next-line t3code/no-global-process-runtime -- CI bootstrap runs without dependencies on the native build runner.
const host = { platform: process.platform, arch: process.arch };
const pins = {
  "darwin-arm64": {
    name: "macos-aarch64.tar.gz",
    archive: "2457a64e896dc24cdbf18b9184a54c224aa19d0df8b6bc2d8bdca1b85416f70b",
    binary: "c8d8cd593bdf81678089a3154fba452f497154dc355461f6093b5c9a8c5a27d2",
  },
  "darwin-x64": {
    name: "macos-x86_64.tar.gz",
    archive: "fb7848b477d6d7f715dc5b5314c7908b49e09153e356a1bd5130e7c0c7693302",
    binary: "716775759aabd360568fae1df24a0a9c646120ddfd7b85355b2817e3b05e6b06",
  },
  "linux-arm64": {
    name: "linux-aarch64.tar.gz",
    archive: "cdde56e7303403cf046eed556622c7b25eff60f847a28f6e52425be2568a1a72",
    binary: "00853ef99c18b3d64a9935526d25cf82172c007114d6ffc678451f96d4202a55",
  },
  "linux-x64": {
    name: "linux-x86_64.tar.gz",
    archive: "ced1aa349a9245bc4d58e38679d9a9a5975a164ff3d92649f7762ed0f5b2bbdf",
    binary: "40b8e24c5432fea2b9514dc20f058be3cfdbdabb5b8d8c33389e303bdec3d28b",
  },
  "win32-x64": {
    name: "windows-x86_64.zip",
    archive: "7b7db3d8da7860fe14026cd823d2dcf24606db7a8ba58df5da4cca3cc8d73131",
    binary: "fabb4af341b34cba5244d415857613ad8d424e08e300e66641e978d36611d7e3",
  },
};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function verifyArchive(pin, archive, extract) {
  if (sha(archive) !== pin.archive) throw new Error("ai-memory archive digest mismatch");
  const binary = extract(archive);
  if (sha(binary) !== pin.binary) throw new Error("ai-memory binary digest mismatch");
  return binary;
}
const source = {
  tag: "v3.7.3",
  tagObject: "158d4302fe71d7cef0b24eed4744d5e3e2cc4f70",
  commit: "00e868c00da11670d4c3cbc24b2adf4d30088db3",
  archive: "a333009b3efc3b03c194a4d013534746e0362388fd3e1f5c1727811806769180",
  lock: "f31b81544e5fb58911abef7d09f22c9f252d9aaaa5ff8a02607dfc779269c6f5",
  tagSigned: false,
  commitSigned: false,
  toolchain: "1.95.0-aarch64-pc-windows-msvc",
};
function verifyArm(bytes, digest) {
  if (sha(bytes) !== digest) throw new Error("Windows ARM64 digest mismatch");
  const offset = bytes.readUInt32LE(60);
  if (
    bytes.readUInt16LE(0) !== 0x5a4d ||
    offset < 64 ||
    bytes.readUInt32LE(offset) !== 0x4550 ||
    bytes.readUInt16LE(offset + 4) !== 0xaa64
  )
    throw new Error("Expected ARM64 PE");
}
const license = path.resolve(__dirname, "../../apps/server/resources/ai-memory-LICENSE.txt");
function verifyMac() {
  const root = path.join(
    process.env.RUNNER_TEMP,
    "ahrena-verify",
    macAppBundle(process.env.RELEASE_VERSION),
    "Contents/Resources/ai-memory/3.7.3",
  );
  const { key, final } = JSON.parse(
    fs.readFileSync(path.join(process.env.RUNNER_TEMP, "memory-build/provenance.json"), "utf8"),
  );
  if (
    key !== "darwin-" + host.arch ||
    sha(fs.readFileSync(path.join(root, key, "ai-memory"))) !== final ||
    !fs.readFileSync(path.join(root, "LICENSE")).equals(fs.readFileSync(license))
  )
    throw new Error("Memory ZIP contents differ from staged resources");
}
function curlArgs(url) {
  return [
    "--proto",
    "=https",
    "-fsSL",
    "--connect-timeout",
    "20",
    "--max-time",
    "240",
    "--retry",
    "3",
    "--retry-max-time",
    "600",
    url,
  ];
}
function buildArm() {
  if (host.platform !== "win32" || host.arch !== "arm64" || process.env.RUNNER_ARCH !== "ARM64")
    throw new Error("Expected native Windows ARM64 runner");
  const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, "memory-arm-"));
  const archive = path.join(root, "source.tar.gz");
  execFileSync("curl.exe", [
    ...curlArgs("https://codeload.github.com/akitaonrails/ai-memory/tar.gz/" + source.commit),
    "-o",
    archive,
  ]);
  if (sha(fs.readFileSync(archive)) !== source.archive) throw new Error("Source digest mismatch");
  execFileSync(path.join(process.env.SystemRoot, "System32/tar.exe"), ["-xf", archive, "-C", root]);
  const cwd = path.join(root, "ai-memory-" + source.commit);
  if (sha(fs.readFileSync(path.join(cwd, "Cargo.lock"))) !== source.lock)
    throw new Error("Cargo.lock digest mismatch");
  execFileSync("rustup", ["toolchain", "install", source.toolchain, "--profile", "minimal"], {
    stdio: "inherit",
  });
  if (
    !/^host: aarch64-pc-windows-msvc$/m.test(
      execFileSync("rustc", ["+" + source.toolchain, "-vV"], { encoding: "utf8" }),
    )
  )
    throw new Error("Unexpected Rust host");
  const target = path.join(root, "target");
  execFileSync(
    "cargo",
    [
      "+" + source.toolchain,
      "build",
      "--locked",
      "--release",
      "-p",
      "ai-memory-cli",
      "--target-dir",
      target,
    ],
    { cwd, stdio: "inherit" },
  );
  const bytes = fs.readFileSync(path.join(target, "release/ai-memory.exe"));
  const digest = sha(bytes);
  verifyArm(bytes, digest);
  const output = path.join(process.env.RUNNER_TEMP, "memory-arm-build");
  fs.mkdirSync(output);
  fs.copyFileSync(license, path.join(output, "LICENSE"));
  fs.writeFileSync(path.join(output, "ai-memory.exe"), bytes, { flag: "wx" });
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "digest=" + digest + "\n");
}
function download(pin, windows, name) {
  const url =
    "https://github.com/akitaonrails/ai-memory/releases/download/v3.7.3/ai-memory-" + pin.name;
  const maxBuffer = 128 * 1024 * 1024;
  const archive = execFileSync(windows ? "curl.exe" : "curl", curlArgs(url), { maxBuffer });
  return verifyArchive(pin, archive, (input) =>
    execFileSync(
      windows ? path.join(process.env.SystemRoot, "System32/tar.exe") : "tar",
      [windows ? "-xOf" : "-xzOf", "-", windows ? name : "./ai-memory"],
      { input, maxBuffer },
    ),
  );
}
function prepare() {
  if (host.arch.toUpperCase() !== process.env.RUNNER_ARCH)
    throw new Error("Require native Node on the target runner");
  const key = host.platform + "-" + host.arch;
  const pin = pins[key];
  if (!pin && key !== "win32-arm64") throw new Error("Missing ai-memory pin for " + key);
  const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, "memory-source-"));
  try {
    const output = path.join(process.env.RUNNER_TEMP, "memory-build");
    const windows = host.platform === "win32";
    const name = windows ? "ai-memory.exe" : "ai-memory";
    const binary = pin
      ? download(pin, windows, name)
      : fs.readFileSync(path.join(process.env.RUNNER_TEMP, "memory-arm/ai-memory.exe"));
    if (!pin) verifyArm(binary, process.env.MEMORY_ARM_DIGEST);
    const dir = path.join(root, "resources/ai-memory/3.7.3", key);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), binary, { mode: 0o700 });
    const manifest = path.join(root, "input.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({ version: "3.7.3", sha256: { [key]: sha(binary) } }),
    );
    const args = [
      "scripts/prepare-owned-memory.ts",
      "--source",
      root,
      "--output",
      output,
      "--manifest",
      manifest,
    ];
    if (host.platform === "darwin")
      args.push("--signer", path.join(__dirname, "sign-release-memory.sh"));
    execFileSync(process.execPath, args, { stdio: "inherit" });
    fs.copyFileSync(license, path.join(output, "resources/ai-memory/3.7.3/LICENSE"));
    const final = JSON.parse(
      fs.readFileSync(path.join(output, "resources/owned-memory-manifest.json"), "utf8"),
    ).sha256[key];
    if (!/^[a-f0-9]{64}$/.test(final) || (host.platform !== "darwin" && final !== sha(binary)))
      throw new Error("Unexpected final digest");
    fs.writeFileSync(
      path.join(output, "provenance.json"),
      JSON.stringify(
        {
          repository: "akitaonrails/ai-memory",
          key,
          version: "3.7.3",
          origin: pin ?? source,
          input: sha(binary),
          final,
        },
        null,
        2,
      ),
    );
    fs.appendFileSync(process.env.GITHUB_ENV, "AHRENA_OWNED_MEMORY_BUILD_DIR=" + output + "\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
module.exports = { curlArgs, pins, verifyArchive, verifyArm };
if (require.main === module) {
  if (process.argv[2] === "verify-mac") verifyMac();
  else if (process.argv[2] === "build-arm") buildArm();
  else if (process.argv[2] === "verify-arm")
    verifyArm(
      fs.readFileSync(
        path.join(
          process.env.RUNNER_TEMP,
          "memory-smoke/resources/ai-memory/3.7.3/win32-arm64/ai-memory.exe",
        ),
      ),
      process.env.MEMORY_ARM_DIGEST,
    );
  else prepare();
}
