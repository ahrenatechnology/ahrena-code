import * as NodeFS from "node:fs"; // @effect-diagnostics nodeBuiltinImport:off - the directory guard is tested on a real directory
import * as NodeOS from "node:os"; // @effect-diagnostics nodeBuiltinImport:off - a temporary directory for the guard tests
import * as NodePath from "node:path"; // @effect-diagnostics nodeBuiltinImport:off - joins paths in the guard tests
import { assert, describe, it } from "@effect/vitest";

import { prepareDirectory, socketLocation, verifyDirectory } from "./SsmProxySocket.ts";

const UID = 501;

describe("#444/AC-7 where the proxy socket lives", () => {
  it("#444/AC-7 sits beside the app's own data when the path is short enough for a socket", () => {
    const place = socketLocation({ baseDir: "/Users/a/.ahrena-code", uid: UID, tmpRoot: "/tmp" });
    assert.equal(place.directory, "/Users/a/.ahrena-code/run");
    assert.equal(place.socketPath, "/Users/a/.ahrena-code/run/ssm-proxy.sock");
  });

  it("#444/AC-7 moves to a per-user directory when the path would not fit a socket", () => {
    const baseDir = `/Users/${"x".repeat(100)}/.ahrena-code`;
    const place = socketLocation({ baseDir, uid: UID, tmpRoot: "/tmp" });
    assert.equal(place.directory, "/tmp/ahrena-ssm-501");
    assert.isBelow(place.socketPath.length, 104);
  });

  it("#444/AC-7 prefers the runtime directory over the temporary one when the path would not fit", () => {
    const baseDir = `/home/${"x".repeat(100)}/.ahrena-code`;
    const place = socketLocation({
      baseDir,
      uid: UID,
      tmpRoot: "/tmp",
      runtimeDir: "/run/user/501",
    });
    assert.equal(place.directory, "/run/user/501/ahrena-ssm-501");
    const short = socketLocation({
      baseDir: "/home/a/.ahrena-code",
      uid: UID,
      tmpRoot: "/tmp",
      runtimeDir: "/run/user/501",
    });
    assert.equal(short.directory, "/home/a/.ahrena-code/run");
  });
});

describe("#444/AC-7 the directory guard", () => {
  const root = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ssm-guard-"));
  const uid = process.getuid?.() ?? 0;

  it("#444/AC-7 creates a 0700 directory owned by the user", () => {
    const base = root();
    const directory = NodePath.join(base, "run");
    assert.equal(prepareDirectory(directory, uid), "ok");
    assert.equal(NodeFS.statSync(directory).mode & 0o777, 0o700);
    assert.equal(verifyDirectory(directory, uid), "ok");
    NodeFS.rmSync(base, { recursive: true, force: true });
  });

  it("#444/AC-7 tightens a directory it owns that was left open", () => {
    const base = root();
    NodeFS.chmodSync(base, 0o755);
    assert.equal(prepareDirectory(base, uid), "ok");
    assert.equal(NodeFS.statSync(base).mode & 0o777, 0o700);
    NodeFS.rmSync(base, { recursive: true, force: true });
  });

  it("#444/AC-7 the client refuses a directory others can enter, one of another owner and a link", () => {
    const base = root();
    NodeFS.chmodSync(base, 0o755);
    assert.equal(verifyDirectory(base, uid), "too-open");
    NodeFS.chmodSync(base, 0o700);
    assert.equal(verifyDirectory(base, uid + 1), "wrong-owner");
    const link = NodePath.join(NodeOS.tmpdir(), `ssm-link-${NodePath.basename(base)}`);
    NodeFS.symlinkSync(base, link);
    assert.equal(verifyDirectory(link, uid), "not-directory");
    assert.equal(verifyDirectory(NodePath.join(base, "missing"), uid), "missing");
    NodeFS.rmSync(link);
    NodeFS.rmSync(base, { recursive: true, force: true });
  });
});
