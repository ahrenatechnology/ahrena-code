// Dependency-free bootstrap for the isolated release runner.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { pins } = require("./prepare-release-memory.cjs");
const { macAppBundle } = require("./ahrena-release.cjs");

// oxlint-disable-next-line t3code/no-global-process-runtime -- Bootstrap runs before workspace dependencies are installed.
const host = { platform: process.platform };
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const version = "3.7.3";
const license = "ai-memory/" + version + "/LICENSE";
const binary = (key) =>
  "ai-memory/" + version + "/" + key + (key.startsWith("win32-") ? "/ai-memory.exe" : "/ai-memory");

function check(valid) {
  if (!valid) throw new Error("Invalid installer resources");
}

function regular(root, relative) {
  let file = root;
  check(fs.lstatSync(root).isDirectory());
  for (const part of relative.split("/")) {
    check(part && part !== "." && part !== ".." && !/[\\:]/.test(part));
    file = path.join(file, part);
    check(!fs.lstatSync(file).isSymbolicLink());
  }
  const stat = fs.lstatSync(file);
  check(
    stat.isFile() &&
      stat.nlink === 1 &&
      fs.realpathSync(file) === path.join(fs.realpathSync(root), relative),
  );
  return file;
}

function candidate(root, platform, arch, env) {
  const dir = platform === "mac" ? root : path.join(root, "release-candidate");
  check(fs.lstatSync(root).isDirectory());
  const manifest = JSON.parse(fs.readFileSync(regular(dir, "RELEASE_MANIFEST.json"), "utf8"));
  check(
    manifest.platform === platform &&
      manifest.arch === arch &&
      manifest.sourceCommit === env.GITHUB_SHA &&
      manifest.version === env.RELEASE_VERSION &&
      manifest.workflowRunUrl ===
        env.GITHUB_SERVER_URL + "/" + env.GITHUB_REPOSITORY + "/actions/runs/" + env.GITHUB_RUN_ID,
  );
  const suffix = { mac: ".dmg", linux: ".AppImage", win: ".exe" }[platform];
  const matches = (name) => name.toLowerCase().endsWith(suffix.toLowerCase());
  const entries = manifest.files.filter(({ name }) => matches(name));
  check(entries.length === 1 && fs.readdirSync(dir).filter(matches).length === 1);
  const [entry] = entries;
  check(entry.name.endsWith(suffix) && !entry.name.includes("/"));
  const file = regular(dir, entry.name);
  const bytes = fs.readFileSync(file);
  check(bytes.length === entry.size && sha(bytes) === entry.sha256);
  return file;
}

function stage(root, output, key, digest, expectedLicense) {
  const file = regular(root, binary(key));
  const mode = fs.statSync(file).mode;
  if (!key.startsWith("win32-")) check((mode & 0o100) !== 0 && (mode & 0o6022) === 0);
  const bytes = fs.readFileSync(file);
  const notice = fs.readFileSync(regular(root, license));
  check(sha(bytes) === digest && notice.equals(expectedLicense));
  fs.mkdirSync(output);
  const target = path.join(output, binary(key));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes, { flag: "wx", mode: mode & 0o777 });
  fs.writeFileSync(path.join(output, license), notice, { flag: "wx" });
  fs.writeFileSync(
    path.join(output, "owned-memory-manifest.json"),
    JSON.stringify({ version, sha256: { [key]: digest } }),
    { flag: "wx" },
  );
}

function member(list, name) {
  const wanted = name.toLowerCase();
  let found = false;
  for (const record of list.replaceAll("\r", "").split(/\n\n+/)) {
    const file = /^Path = (.+)$/m.exec(record)?.[1];
    if (!file) continue;
    const normalized = path.win32.normalize(file).toLowerCase();
    if (
      wanted.startsWith("$pluginsdir\\") &&
      /(?:^|\\)app-(?:32|64|arm64)\.(?:7z|zip)$/.test(normalized)
    ) {
      check(file === name);
    }
    if (normalized !== wanted && !wanted.startsWith(normalized + "\\")) continue;
    check(!/^(?:Symbolic Link = .+|Hard Link = .+|Attributes = .* l)/m.test(record));
    if (normalized === wanted) {
      check(!found && file === name && !/^(?:Folder = \+|Attributes = .* d)/m.test(record));
      found = true;
    }
  }
  check(found);
  return name;
}

function squashOffset(image) {
  check(
    image.toString("latin1", 0, 6) === "\x7fELF\x02\x01" &&
      image.toString("latin1", 8, 11) === "AI\x02",
  );
  const offset =
    Number(image.readBigUInt64LE(40)) + image.readUInt16LE(58) * image.readUInt16LE(60);
  check(image.toString("latin1", offset, offset + 4) === "hsqs");
  return offset;
}

function checkMembers(description, files) {
  const required = new Map();
  for (const file of files) {
    required.set(file, "file");
    for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) {
      required.set(dir, "dir");
    }
  }
  const seen = new Set();
  for (const line of description.split("\n")) {
    const [type, name] = line.split(" ", 2);
    if (!required.has(name)) continue;
    check(!seen.has(name) && required.get(name) === type);
    seen.add(name);
  }
  check(seen.size === required.size);
}

function squashFile(stat, file) {
  const lines = stat.split("\n");
  check(lines[0] === "Name: " + path.posix.basename(file));
  const extended = lines[1] === "Inode type: extended file";
  check(extended || lines[1] === "Inode type: file");
  if (extended) check(lines.includes("Hard link count: 1"));
  const access = /^Access: 0([0-7]{1,4})$/.exec(lines[3]);
  check(access);
  const mode = Number.parseInt(access[1], 8);
  const size = Number(/^File size: ([0-9]+)$/m.exec(stat)?.[1]);
  const isLicense = file === "resources/" + license;
  check(size > 0 && size <= (isLicense ? 1024 ** 2 : 256 * 1024 ** 2));
  if (!isLicense) check((mode & 0o100) !== 0 && (mode & 0o6022) === 0);
  return { mode, size };
}

function extractSquash(image, temp, files, run) {
  // rdsquashfs 1.2 reads its superblock at byte zero and has no offset option.
  const bytes = fs.readFileSync(image);
  const squash = path.join(temp, "payload.squashfs");
  fs.writeFileSync(squash, bytes.subarray(squashOffset(bytes)), { flag: "wx", mode: 0o600 });
  const read = (args, limit) => run("/usr/bin/rdsquashfs", [...args, squash], limit);
  checkMembers(read(["--describe"], 16 * 1024 ** 2).toString(), files);
  const dest = path.join(temp, "payload");
  fs.mkdirSync(dest);
  for (const file of files) {
    const stat = read(["--stat", file], 4 * 1024 ** 2).toString();
    const { mode, size } = squashFile(stat, file);
    const data = read(["--cat", file], size);
    check(Buffer.isBuffer(data) && data.length === size);
    const target = path.join(dest, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data, { flag: "wx", mode: mode & 0o777 });
  }
}

function extract(platform, arch, image, temp, run, verify) {
  const dest = path.join(temp, "payload");
  if (platform === "mac") {
    run("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", dest, image]);
    try {
      const apps = fs.readdirSync(dest).filter((name) => name.endsWith(".app"));
      const app = macAppBundle(process.env.RELEASE_VERSION);
      check(apps.length === 1 && apps[0] === app);
      const resources = app + "/Contents/Resources";
      regular(dest, resources + "/" + license);
      verify(path.join(dest, resources));
    } finally {
      run("hdiutil", ["detach", dest, "-force"]);
    }
    return;
  }
  check(["x64", "arm64"].includes(arch));
  const key = (platform === "linux" ? "linux-" : "win32-") + arch;
  const files = [license, binary(key)].map((file) => "resources/" + file);
  if (platform === "linux") {
    extractSquash(image, temp, files, run);
  } else {
    // Never let archive paths choose a destination on the runner.
    const unpack = (archive, names, type) => {
      const list = run("7z", ["l", "-slt", "-ba", "-sccUTF-8", type, archive]).toString();
      for (const file of names) {
        const name = member(list, file.replaceAll("/", "\\"));
        const target = path.join(temp, file.startsWith("$") ? "app.7z" : "payload/" + file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, run("7z", ["x", "-so", "-spd", type, archive, name]), {
          flag: "wx",
        });
      }
    };
    unpack(image, ["$PLUGINSDIR/app-" + (arch === "x64" ? "64" : "arm64") + ".7z"], "-tNsis");
    unpack(path.join(temp, "app.7z"), files, "-t7z");
  }
  regular(dest, files[0]);
  verify(path.join(dest, "resources"));
}

function main(env) {
  const [platform, arch] = env.MEMORY_TARGET.split("-");
  const native = { mac: "darwin", win: "win32", linux: "linux" }[platform];
  check(
    native &&
      native === host.platform &&
      arch.toUpperCase() === env.RUNNER_ARCH &&
      ["arm64", "x64"].includes(arch),
  );
  const key = native + "-" + arch;
  const root = env.RUNNER_TEMP;
  const reference = path.join(root, "memory-smoke");
  const provenance = JSON.parse(fs.readFileSync(regular(reference, "provenance.json"), "utf8"));
  const manifest = JSON.parse(
    fs.readFileSync(regular(reference, "resources/owned-memory-manifest.json"), "utf8"),
  );
  const input = pins[key]?.binary ?? env.MEMORY_ARM_DIGEST;
  check(
    input &&
      provenance.key === key &&
      provenance.version === version &&
      provenance.input === input &&
      manifest.version === version &&
      manifest.sha256[key] === provenance.final &&
      (platform === "mac" || provenance.final === input),
  );
  const expectedLicense = fs.readFileSync(
    path.resolve(__dirname, "../../apps/server/resources/ai-memory-LICENSE.txt"),
  );
  const image = candidate(path.join(root, "installer"), platform, arch, env);
  const temp = fs.mkdtempSync(path.join(root, "extract-"));
  try {
    extract(
      platform,
      arch,
      image,
      temp,
      (tool, args, maxBuffer = 1024 * 1024 * 1024) =>
        execFileSync(tool, args, {
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer,
        }),
      (resources) =>
        stage(
          resources,
          path.join(root, "installer-memory"),
          key,
          provenance.final,
          expectedLicense,
        ),
    );
  } finally {
    if (platform === "mac") fs.rmdirSync(temp);
    else fs.rmSync(temp, { recursive: true, force: true });
  }
}
module.exports = { candidate, stage, member, squashOffset, extract };
if (require.main === module) {
  try {
    main(process.env);
  } catch (error) {
    const code = error.code === "ENOENT" ? "missing-tool-or-file" : "invalid-installer";
    console.error("Installer memory verification failed", { code, correlationId: randomUUID() });
    process.exitCode = 1;
  }
}
