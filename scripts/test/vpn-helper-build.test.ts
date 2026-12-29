// oxlint-disable effecttsgo/node-builtin-import -- The test runs a shell script and writes its fixtures with node:fs.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

const SCRIPT = NodePath.resolve(import.meta.dirname, "../../native/vpn-helper/build-release.sh");
// The build and sign modes refuse to run off macOS, so those cases run only there.
const onMac =
  NodeChildProcess.spawnSync("uname", ["-s"], { encoding: "utf8" }).stdout.trim() === "Darwin";

// Stubs for cargo, rustc, codesign and otool on PATH: no Rust toolchain or signing identity needed.
// Each cargo call is logged with the variables build.rs reads.
const CARGO = `#!/bin/bash
bin=""
prev=""
for arg in "$@"; do [[ "$prev" == "--bin" ]] && bin="$arg"; prev="$arg"; done
printf '%s|%s|%s|%s|%s\\n' "$*" "\${AHRENA_VPN_HELPER_TEAM_ID-unset}" "\${AHRENA_CODE_APPLE_TEAM_ID-unset}" "\${AHRENA_VPN_ENGINE_CDHASH-unset}" "\${AHRENA_VPN_CLIENT_CDHASH-unset}" >> "$STUB_LOG"
if [[ "$1" == "build" ]]; then
  mkdir -p "$CARGO_TARGET_DIR/release"
  printf 'binary %s' "$bin" > "$CARGO_TARGET_DIR/release/$bin"
fi
`;
const RUSTC = `#!/bin/bash
echo "rustc 0.0.0 (stub)"
`;
const CODESIGN = `#!/bin/bash
if [[ "$1" == "-dvvv" ]]; then
  echo "CDHash=$(shasum "$2" | cut -c1-16)" >&2
else
  echo "codesign $*" >> "$STUB_LOG.sign"
  echo "signed" >> "\${@: -1}"
fi
`;
const OTOOL = `#!/bin/bash
echo "$2:"
echo "	/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)"
[[ -z "\${STUB_BAD_LIB:-}" ]] || echo "	$STUB_BAD_LIB (compatibility version 1.0.0)"
`;

const setup = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vpn-helper-build-"));
  const helperDir = NodePath.join(root, "native/vpn-helper");
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(helperDir, { recursive: true });
  NodeFS.mkdirSync(bin);
  NodeFS.copyFileSync(SCRIPT, NodePath.join(helperDir, "build-release.sh"));
  for (const [name, body] of [
    ["cargo", CARGO],
    ["rustc", RUSTC],
    ["codesign", CODESIGN],
    ["otool", OTOOL],
  ] as const) {
    NodeFS.writeFileSync(NodePath.join(bin, name), body, { mode: 0o755 });
  }
  const log = NodePath.join(root, "stub.log");
  const run = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
    NodeChildProcess.spawnSync("bash", [NodePath.join(helperDir, "build-release.sh"), ...args], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HOME: root,
        STUB_LOG: log,
        ...env,
      },
    });
  const calls = () =>
    NodeFS.existsSync(log)
      ? NodeFS.readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split("|"))
      : [];
  const signed = () =>
    NodeFS.existsSync(`${log}.sign`) ? NodeFS.readFileSync(`${log}.sign`, "utf8") : "";
  const dist = (name: string) => NodePath.join(helperDir, "dist/arm64", name);
  const read = (name: string) => NodeFS.readFileSync(dist(name), "utf8");
  return { root, run, calls, signed, dist, read };
};

const ARCH = ["--arch", "arm64"];
const SIGN = [...ARCH, "--sign-identity", "IDENTITY", "--keychain", "KEYCHAIN"];
const PINS = {
  AHRENA_VPN_ENGINE_CDHASH: "engine-cdhash-for-test",
  AHRENA_VPN_CLIENT_CDHASH: "client-cdhash-for-test",
  AHRENA_CODE_APPLE_TEAM_ID: "TEAM1234",
};
const sha256 = (path: string) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(path)).digest("hex");
const valueIn = (text: string, name: string) => new RegExp(`^${name}=(.+)$`, "m").exec(text)?.[1];

describe("native/vpn-helper/build-release.sh build modes", () => {
  it.skipIf(!onMac)(
    "builds the client with no team id or pins, even when the job has them, and never signs",
    () => {
      const { run, calls, signed, read } = setup();
      const result = run(["build-client", ...ARCH], PINS);
      assert.equal(result.status, 0, result.stderr);
      const [client, ...rest] = calls();
      assert.deepStrictEqual(rest, []);
      assert.isTrue(client![0]!.includes("--bin vpn-helper-client"));
      assert.deepStrictEqual(client!.slice(1, 5), ["unset", "unset", "unset", "unset"]);
      assert.equal(read("vpn-helper-client"), "binary vpn-helper-client");
      assert.equal(signed(), "");
    },
  );

  it.skipIf(!onMac)("builds the helper with the team id and both pins, and never signs", () => {
    const { run, calls, signed, read } = setup();
    const result = run(["build-helper", ...ARCH], PINS);
    assert.equal(result.status, 0, result.stderr);
    const [helper, ...rest] = calls();
    assert.deepStrictEqual(rest, []);
    assert.isTrue(helper![0]!.includes("--bin ahrena-vpn-helper"));
    assert.equal(helper![1], "TEAM1234");
    assert.equal(helper![3], "engine-cdhash-for-test");
    assert.equal(helper![4], "client-cdhash-for-test");
    assert.equal(read("ahrena-vpn-helper"), "binary ahrena-vpn-helper");
    assert.equal(signed(), "");
  });

  it.skipIf(!onMac)("builds locked and offline, so no crate is fetched by a build", () => {
    const { run, calls } = setup();
    assert.equal(run(["build-client", ...ARCH], PINS).status, 0);
    assert.equal(run(["build-helper", ...ARCH], PINS).status, 0);
    assert.equal(calls().length, 2);
    for (const call of calls()) {
      assert.isTrue(call[0]!.includes("--locked"), call[0]);
      assert.isTrue(call[0]!.includes("--offline"), call[0]);
    }
  });

  for (const [name, pins] of [
    ["engine cdhash", { ...PINS, AHRENA_VPN_ENGINE_CDHASH: "  " }],
    ["client cdhash", { ...PINS, AHRENA_VPN_CLIENT_CDHASH: "" }],
    ["team id", { ...PINS, AHRENA_CODE_APPLE_TEAM_ID: " " }],
  ] as const) {
    it.skipIf(!onMac)(`refuses to build the helper with a blank ${name}`, () => {
      const { run, calls } = setup();
      assert.notEqual(run(["build-helper", ...ARCH], pins).status, 0);
      assert.deepStrictEqual(calls(), []);
    });
  }

  it.skipIf(!onMac)("refuses to build a binary that links a library outside the system", () => {
    const { run } = setup();
    const env = { ...PINS, STUB_BAD_LIB: "/opt/homebrew/lib/libssl.dylib" };
    assert.notEqual(run(["build-client", ...ARCH], env).status, 0);
    assert.notEqual(run(["build-helper", ...ARCH], env).status, 0);
  });

  it("takes no signing identity in a build mode", () => {
    const { run, calls } = setup();
    assert.notEqual(run(["build-client", ...SIGN], PINS).status, 0);
    assert.notEqual(run(["build-helper", ...SIGN], PINS).status, 0);
    assert.deepStrictEqual(calls(), []);
  });
});

describe("native/vpn-helper/build-release.sh sign modes", () => {
  const built = () => {
    const ctx = setup();
    assert.equal(ctx.run(["build-client", ...ARCH], PINS).status, 0);
    assert.equal(ctx.run(["build-helper", ...ARCH], PINS).status, 0);
    return ctx;
  };

  it.skipIf(!onMac)("signs the client with the hardened runtime and exports its cdhash", () => {
    const { run, calls, signed, read } = built();
    const before = calls().length;
    const result = run(["sign-client", ...SIGN]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(calls().length, before);
    assert.isTrue(signed().includes("--options runtime"));
    assert.isTrue(signed().includes("--identifier technology.ahrena.code.vpn-client"));
    assert.isTrue(signed().includes("--keychain KEYCHAIN"));
    assert.isFalse(signed().includes("--entitlements"));
    assert.match(
      valueIn(read("client-cdhash.env"), "AHRENA_VPN_CLIENT_CDHASH") ?? "",
      /^[0-9a-f]{16}$/,
    );
  });

  it.skipIf(!onMac)("signs the helper only against the cdhash of the client it ships", () => {
    const { run, calls, signed, read } = built();
    assert.equal(run(["sign-client", ...SIGN]).status, 0);
    const pin = valueIn(read("client-cdhash.env"), "AHRENA_VPN_CLIENT_CDHASH");
    const before = calls().length;
    const result = run(["sign-helper", ...SIGN], { AHRENA_VPN_CLIENT_CDHASH: pin ?? "" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(calls().length, before);
    assert.isTrue(signed().includes("--identifier technology.ahrena.code.vpn-helper"));
    const env = read("helper-cdhash.env");
    assert.equal(valueIn(env, "AHRENA_VPN_CLIENT_CDHASH"), pin);
    assert.match(valueIn(env, "AHRENA_VPN_HELPER_CDHASH") ?? "", /^[0-9a-f]{16}$/);
  });

  it.skipIf(!onMac)("refuses to sign a helper whose pin is not the client's cdhash", () => {
    const { run, signed, read } = built();
    assert.equal(run(["sign-client", ...SIGN]).status, 0);
    const helperBefore = read("ahrena-vpn-helper");
    assert.notEqual(run(["sign-helper", ...SIGN], PINS).status, 0);
    assert.notEqual(run(["sign-helper", ...SIGN], { AHRENA_VPN_CLIENT_CDHASH: " " }).status, 0);
    assert.isFalse(signed().includes("technology.ahrena.code.vpn-helper"));
    assert.equal(read("ahrena-vpn-helper"), helperBefore);
  });

  it.skipIf(!onMac)("refuses to sign a binary that links a library outside the system", () => {
    const { run } = built();
    const result = run(["sign-client", ...SIGN], { STUB_BAD_LIB: "/usr/local/lib/libssl.dylib" });
    assert.notEqual(result.status, 0);
  });

  it("needs an identity to sign, and takes none to fetch", () => {
    const { run } = setup();
    assert.notEqual(run(["sign-client", ...ARCH]).status, 0);
    assert.notEqual(run(["sign-helper", ...ARCH]).status, 0);
    assert.notEqual(run(["fetch", ...ARCH, "--sign-identity", "IDENTITY"]).status, 0);
  });
});

describe("native/vpn-helper/build-release.sh stage and fetch", () => {
  const artifact = (root: string, body = "built elsewhere") => {
    const file = NodePath.join(root, `downloaded-${body.length}`);
    NodeFS.writeFileSync(file, body);
    return file;
  };
  const stage = (file: string, sha: string, kind = "client") => [
    "stage",
    ...ARCH,
    "--kind",
    kind,
    "--file",
    file,
    "--sha256",
    sha,
  ];

  it("stages a binary only when its hash is the one the build job published", () => {
    const { root, run, read } = setup();
    const file = artifact(root);
    const client = run(stage(file, sha256(file)));
    assert.equal(client.status, 0, client.stderr);
    assert.equal(read("vpn-helper-client"), "built elsewhere");
    const helper = run(stage(file, sha256(file), "helper"));
    assert.equal(helper.status, 0, helper.stderr);
    assert.equal(read("ahrena-vpn-helper"), "built elsewhere");
  });

  it("refuses a binary whose hash differs, a malformed hash, a link and an unknown kind", () => {
    const { root, run, dist } = setup();
    const file = artifact(root);
    const link = NodePath.join(root, "link");
    NodeFS.symlinkSync(file, link);
    assert.notEqual(run(stage(file, sha256(artifact(root, "other")))).status, 0);
    assert.notEqual(run(stage(file, "ABC")).status, 0);
    assert.notEqual(run(stage(link, sha256(file))).status, 0);
    assert.notEqual(run(stage(file, sha256(file), "engine")).status, 0);
    assert.isFalse(NodeFS.existsSync(dist("vpn-helper-client")));
  });

  it("only fetches with fetch, and refuses an unknown architecture", () => {
    const { run, calls } = setup();
    const fetched = run(["fetch", "--arch", "x64"]);
    assert.equal(fetched.status, 0, fetched.stderr);
    assert.isTrue(calls()[0]![0]!.startsWith("fetch --locked"));
    assert.notEqual(run(["build-client", "--arch", "ia32"]).status, 0);
  });
});
