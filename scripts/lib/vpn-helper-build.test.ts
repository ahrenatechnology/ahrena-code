// @effect-diagnostics nodeBuiltinImport:off - the test runs a shell script and writes its fixtures with node:fs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

const SCRIPT = NodePath.resolve(import.meta.dirname, "../../native/vpn-helper/build-release.sh");
// The script refuses to build off macOS, so the build cases run only there (#443).
const onMac =
  NodeChildProcess.spawnSync("uname", ["-s"], { encoding: "utf8" }).stdout.trim() === "Darwin";

// Fake cargo, rustc, codesign and otool on PATH, so the release script runs without a Rust toolchain (#443).
// They also let it run without a signing identity (#443).
// Each cargo call is logged with the variables build.rs reads (#443).
const CARGO = `#!/bin/bash
bin=""
prev=""
for arg in "$@"; do [[ "$prev" == "--bin" ]] && bin="$arg"; prev="$arg"; done
printf '%s|%s|%s|%s|%s\\n' "$*" "\${AHRENA_VPN_HELPER_TEAM_ID-unset}" "\${T3CODE_APPLE_TEAM_ID-unset}" "\${AHRENA_VPN_ENGINE_CDHASH-unset}" "\${AHRENA_VPN_CLIENT_CDHASH-unset}" >> "$STUB_LOG"
if [[ "$1" == "build" ]]; then
  mkdir -p "$CARGO_TARGET_DIR/release"
  printf 'binary %s %s' "$bin" "\${AHRENA_VPN_CLIENT_CDHASH-none}" > "$CARGO_TARGET_DIR/release/$bin"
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
  return { root, helperDir, run, calls, log };
};

const BUILD = ["build", "--arch", "arm64", "--sign-identity", "IDENTITY", "--keychain", "KEYCHAIN"];
const PINS = {
  AHRENA_VPN_ENGINE_CDHASH: "engine-cdhash-for-test",
  T3CODE_APPLE_TEAM_ID: "TEAM1234",
};

describe("native/vpn-helper/build-release.sh", () => {
  it.skipIf(!onMac)(
    "builds the client without a team id or pins, then the helper with both pins",
    () => {
      const { helperDir, run, calls } = setup();
      const result = run(BUILD, PINS);
      assert.equal(result.status, 0, result.stderr);
      const [client, helper] = calls();
      assert.isTrue(client![0]!.includes("--bin vpn-helper-client"));
      assert.deepStrictEqual(client!.slice(1, 5), ["unset", "unset", "unset", "unset"]);
      assert.isTrue(helper![0]!.includes("--bin ahrena-vpn-helper"));
      assert.equal(helper![1], "TEAM1234");
      assert.equal(helper![3], "engine-cdhash-for-test");
      const env = NodeFS.readFileSync(
        NodePath.join(helperDir, "dist/arm64/helper-cdhash.env"),
        "utf8",
      );
      const clientHash = /^AHRENA_VPN_CLIENT_CDHASH=(.+)$/m.exec(env)?.[1];
      assert.isString(clientHash);
      assert.equal(helper![4], clientHash);
      assert.isTrue(/^AHRENA_VPN_HELPER_CDHASH=.+$/m.test(env));
    },
  );

  it.skipIf(!onMac)(
    "builds locked and offline, so no crate is fetched next to the identity",
    () => {
      const { run, calls } = setup();
      assert.equal(run(BUILD, PINS).status, 0);
      for (const call of calls()) {
        assert.isTrue(call[0]!.includes("--locked"), call[0]);
        assert.isTrue(call[0]!.includes("--offline"), call[0]);
      }
    },
  );

  it.skipIf(!onMac)("ships the client it pinned, never a rebuilt one", () => {
    const { helperDir, run } = setup();
    assert.equal(run(BUILD, PINS).status, 0);
    const shipped = NodeFS.readFileSync(
      NodePath.join(helperDir, "dist/arm64/vpn-helper-client"),
      "utf8",
    );
    // The stub client was built with no pin; a rebuild with the pin set would say otherwise (#443).
    assert.equal(shipped, "binary vpn-helper-client none");
  });

  it.skipIf(!onMac)(
    "signs both with their identifiers, the hardened runtime and the keychain",
    () => {
      const { run, log } = setup();
      assert.equal(run(BUILD, PINS).status, 0);
      const signed = NodeFS.readFileSync(`${log}.sign`, "utf8");
      assert.isTrue(signed.includes("--options runtime"));
      assert.isTrue(signed.includes("--identifier technology.ahrena.code.vpn-client"));
      assert.isTrue(signed.includes("--identifier technology.ahrena.code.vpn-helper"));
      assert.isTrue(signed.includes("--keychain KEYCHAIN"));
      assert.isFalse(signed.includes("--entitlements"));
    },
  );

  it.skipIf(!onMac)("refuses to build the helper without the engine cdhash", () => {
    const { run, calls } = setup();
    const result = run(BUILD, { T3CODE_APPLE_TEAM_ID: "TEAM1234", AHRENA_VPN_ENGINE_CDHASH: "  " });
    assert.notEqual(result.status, 0);
    assert.deepStrictEqual(calls(), []);
  });

  it.skipIf(!onMac)("refuses to build the helper without a team id", () => {
    const { run, calls } = setup();
    const result = run(BUILD, { AHRENA_VPN_ENGINE_CDHASH: "engine-cdhash-for-test" });
    assert.notEqual(result.status, 0);
    assert.deepStrictEqual(calls(), []);
  });

  it.skipIf(!onMac)("refuses a binary that links a library outside the system", () => {
    const { run } = setup();
    const result = run(BUILD, { ...PINS, STUB_BAD_LIB: "/opt/homebrew/lib/libssl.dylib" });
    assert.notEqual(result.status, 0);
  });

  it("only fetches with fetch, and takes no identity there", () => {
    const { run, calls } = setup();
    const fetched = run(["fetch", "--arch", "x64"]);
    assert.equal(fetched.status, 0, fetched.stderr);
    assert.isTrue(calls()[0]![0]!.startsWith("fetch --locked"));
    assert.notEqual(run(["fetch", "--arch", "x64", "--sign-identity", "IDENTITY"]).status, 0);
    assert.notEqual(run(["build", "--arch", "ia32", "--sign-identity", "IDENTITY"]).status, 0);
  });
});
