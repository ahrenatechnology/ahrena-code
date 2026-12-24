const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const test = require("node:test");
const {
  candidate,
  stage,
  member,
  squashOffset,
  extract,
} = require("./verify-installer-memory.cjs");

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, "installer-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("#696 selects one checksummed installer for the native lane and run", (t) => {
  const root = fixture(t);
  const dir = path.join(root, "release-candidate");
  fs.mkdirSync(dir);
  const name = "Ahrena-Code-arm64.AppImage";
  const env = {
    GITHUB_SHA: "abc",
    RELEASE_VERSION: "1",
    GITHUB_SERVER_URL: "host",
    GITHUB_REPOSITORY: "repo",
    GITHUB_RUN_ID: "42",
  };
  fs.writeFileSync(path.join(dir, name), "image");
  fs.writeFileSync(
    path.join(dir, "RELEASE_MANIFEST.json"),
    JSON.stringify({
      platform: "linux",
      arch: "arm64",
      sourceCommit: "abc",
      version: "1",
      workflowRunUrl: "host/repo/actions/runs/42",
      files: [{ name, size: 5, sha256: hash("image") }],
    }),
  );
  assert.equal(candidate(root, "linux", "arm64", env), path.join(dir, name));
  assert.throws(() => candidate(root, "linux", "x64", env));
  assert.throws(() => candidate(root, "linux", "arm64", { ...env, GITHUB_SHA: "other" }));
  fs.writeFileSync(path.join(dir, "extra.AppImage"), "image");
  assert.throws(() => candidate(root, "linux", "arm64", env));
  fs.unlinkSync(path.join(dir, "extra.AppImage"));
  fs.writeFileSync(path.join(dir, name), "other");
  assert.throws(() => candidate(root, "linux", "arm64", env));
});

test("#696 stages only verified final bytes and checks mode before smoke", (t) => {
  const root = fixture(t);
  const dir = path.join(root, "ai-memory/3.7.3/linux-x64");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "ai-memory");
  const license = path.join(dir, "../LICENSE");
  fs.writeFileSync(file, "final", { mode: 0o644 });
  fs.writeFileSync(license, "license");
  const output = path.join(root, "checked");
  const check = () => stage(root, output, "linux-x64", hash("final"), Buffer.from("license"));
  if (path.sep !== "\\") {
    assert.throws(check);
    fs.chmodSync(file, 0o755);
  }
  fs.writeFileSync(file, "wrong");
  assert.throws(check);
  fs.writeFileSync(file, "final");
  fs.writeFileSync(license, "wrong");
  assert.throws(check);
  fs.writeFileSync(license, "license");
  fs.renameSync(dir, dir + "-other");
  fs.symlinkSync(dir + "-other", dir, "junction");
  assert.throws(check);
  fs.unlinkSync(dir);
  fs.renameSync(dir + "-other", dir);
  check();
  assert.equal(fs.readFileSync(path.join(output, path.relative(root, file)), "utf8"), "final");
});

test("#696 NSIS selects exact architecture payload and rejects duplicate or linked members", () => {
  const name = "$PLUGINSDIR\\app-arm64.7z";
  const row = "Path = " + name + "\r\nSize = 123\r\n";
  assert.equal(member(row, name), name);
  assert.throws(() => member(row, "$PLUGINSDIR\\app-64.7z"));
  assert.throws(() => member(row + "\r\n" + row, name));
  assert.throws(() => member(row + "Symbolic Link = elsewhere\r\n", name));
  assert.throws(() => member(row.replace("$PLUGINSDIR", ".."), name));
});

test("#696 derives SquashFS offset from ELF without running AppImage", () => {
  const image = Buffer.alloc(196);
  image.write("\x7fELF\x02\x01", "latin1");
  image.write("AI\x02", 8);
  image.writeBigUInt64LE(128n, 40);
  image.writeUInt16LE(64, 58);
  image.writeUInt16LE(1, 60);
  image.write("hsqs", 192);
  assert.equal(squashOffset(image), 192);
  assert.throws(() => squashOffset(image.subarray(0, 192)));
});

test("#696 detaches read-only DMG even when packaged resources are missing", (t) => {
  const calls = [];
  assert.throws(() =>
    extract(
      "mac",
      "arm64",
      "fixture.dmg",
      fixture(t),
      (tool, args) => calls.push([tool, ...args]),
      () => {
        throw new Error("missing");
      },
    ),
  );
  assert.ok(calls[0].includes("-readonly"));
  assert.equal(calls[1][1], "detach");
});

test("#696 rejects NSIS link ancestors and ambiguous architecture payloads", () => {
  const file = "resources\\ai-memory\\3.7.3\\LICENSE";
  assert.throws(() => member("Path = resources\nSymbolic Link = outside\n\nPath = " + file, file));
  const payload = "$PLUGINSDIR\\app-64.7z";
  assert.throws(() =>
    member("Path = " + payload + "\n\nPath = $PLUGINSDIR\\app-arm64.7z", payload),
  );
});

test("#696 passes the final nested NSIS bytes to smoke staging on both architectures", (t) => {
  for (const arch of ["x64", "arm64"]) {
    const root = fixture(t);
    const key = "win32-" + arch;
    const payload = "$PLUGINSDIR\\app-" + (arch === "x64" ? "64" : "arm64") + ".7z";
    const license = "resources\\ai-memory\\3.7.3\\LICENSE";
    const binary = "resources\\ai-memory\\3.7.3\\" + key + "\\ai-memory.exe";
    const run = (tool, args) => {
      assert.equal(tool, "7z");
      if (args[0] === "l")
        return args.includes("-tNsis")
          ? "Path = " + payload
          : "Path = " + license + "\n\nPath = " + binary;
      assert.ok(args.includes("-so"));
      return Buffer.from(
        new Map([
          [payload, "nested"],
          [license, "notice"],
          [binary, "final"],
        ]).get(args.at(-1)),
      );
    };
    const out = path.join(root, "staged");
    extract("win", arch, "fixture.exe", root, run, (resources) =>
      stage(resources, out, key, hash("final"), Buffer.from("notice")),
    );
    assert.equal(
      fs.readFileSync(path.join(out, "ai-memory/3.7.3", key, "ai-memory.exe"), "utf8"),
      "final",
    );
  }
});

test("#696 Linux installs squashfs-tools only when missing and requires unsquashfs afterwards", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../workflows/ahrena-release.yml"), "utf8");
  const job = workflow.split("\n  memory-smoke:\n")[1].split("\n  publish:\n")[0];
  const step = job.split("      - name: ").find((block) => block.includes("unsquashfs"));
  assert.match(step, /if: runner.os == 'Linux'/);
  const script = step.split("        run: ")[1].replace(/^\|\n/, "");

  const run = (state) =>
    require("node:child_process").spawnSync(
      "bash",
      [
        "--noprofile",
        "--norc",
        "-ec",
        `
    PATH=/nonexistent
    if [[ $state == present ]]; then unsquashfs() { :; }; fi
    sudo() {
      echo "$*"
      if [[ $1 == apt-get && $2 == install ]]; then
        if [[ $state == success ]]; then unsquashfs() { :; }; fi
      fi
    }
    ${script}
  `,
      ],
      { env: { state }, encoding: "utf8" },
    );
  const present = run("present");
  assert.equal(present.status, 0);
  assert.equal(present.stdout, "");
  const installed = run("success");
  assert.equal(installed.status, 0);
  assert.equal(
    installed.stdout,
    "apt-get update\napt-get install -y --no-install-recommends squashfs-tools=1:4.6.1-1build1\n",
  );
  assert.equal(run("missing").status, 1);
});

test("#696 Linux audits preinstalled and prepared unsquashfs before extraction", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../workflows/ahrena-release.yml"), "utf8");
  const job = workflow.split("\n  memory-smoke:\n")[1].split("\n  publish:\n")[0];
  const steps = job.split("      - name: ");
  const audit = steps.findIndex((step) => step.includes("audit_squashfs.py"));
  assert.ok(audit > steps.findIndex((step) => step.includes("apt-get install")));
  assert.ok(audit < steps.findIndex((step) => step.includes("verify-installer-memory.cjs")));
  assert.match(steps[audit], /if: runner.os == 'Linux'\n/);
  assert.match(steps[audit], /set -euo pipefail/);
  assert.doesNotMatch(job, /continue-on-error/);
});
