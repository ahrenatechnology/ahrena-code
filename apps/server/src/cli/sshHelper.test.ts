// oxlint-disable effecttsgo/node-builtin-import -- the probe under test speaks raw node:http, so the test serves a real truncated response.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { assert, it } from "@effect/vitest";

import { renderBootServiceUnit } from "../cloud/bootService.ts";
import { keepsRunningServer, probe, serviceOwnerOf, updateLegacyService } from "./sshHelper.ts";

const runtime = (fields: Record<string, unknown>) =>
  JSON.stringify({ version: 1, pid: 42, port: 3773, ...fields });

it("keeps a same-or-newer server and replaces an older or unidentified one", () => {
  assert.isTrue(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 42, "0.1.6"));
  assert.isTrue(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.6"),
  );
  assert.isFalse(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.7"),
  );
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.5" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 7, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({}), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "latest" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer("", 42, "0.1.6"));
});

it("treats a response cut off mid-body as not ready", async () => {
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(200);
    response.write("partial", () => response.socket?.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as NodeNet.AddressInfo;
    assert.strictEqual(await probe(port, 500), "not-ready");
  } finally {
    server.close();
  }
});

const serviceHome = (activeVersion: string | undefined, servedHome?: string) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ssh-service-owner-"));
  const home = NodePath.join(root, ".ahrena-code");
  NodeFS.mkdirSync(NodePath.join(home, "runtime"), { recursive: true });
  if (activeVersion !== undefined) {
    NodeFS.writeFileSync(
      NodePath.join(home, "runtime", "service-state.json"),
      JSON.stringify({ protocol: 4, activeVersion }),
    );
  }
  const unitPath = NodePath.join(root, "t3code.service");
  const unitHome = servedHome ?? home;
  NodeFS.writeFileSync(
    unitPath,
    renderBootServiceUnit({
      program: [
        `${unitHome}/runtime/versions/${activeVersion ?? "1.0.0"}/t3`,
        "__service-launcher",
      ],
      baseDir: unitHome,
      logPath: `${unitHome}/logs/boot-service.log`,
      unitPath,
    }),
  );
  return { root, home, serviceUnits: [{ path: unitPath }] };
};

it.each([
  ["an older version", "1.0.0", "update"],
  ["this version", "1.2.3", "current"],
  ["a newer version", "2.0.0", "current"],
] as const)(
  "#939/AC-1 says a boot service serving the home on %s needs an update or not",
  async (_, activeVersion, expected) => {
    const { root, home, serviceUnits } = serviceHome(activeVersion);
    try {
      assert.equal(
        await serviceOwnerOf({ baseDir: home, serviceUnits, version: "1.2.3", now: 0 }),
        expected,
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

it("#939/AC-6 finds no boot service for a home without a unit or with another home's unit", async () => {
  const { root, home, serviceUnits } = serviceHome("1.0.0", "/elsewhere/.ahrena-code");
  try {
    assert.isUndefined(
      await serviceOwnerOf({ baseDir: home, serviceUnits, version: "1.2.3", now: 0 }),
    );
    assert.isUndefined(
      await serviceOwnerOf({
        baseDir: home,
        serviceUnits: [{ path: NodePath.join(root, "missing.service") }],
        version: "1.2.3",
        now: 0,
      }),
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("#1052/AC-4 sends an SSH launch to install over an Ahrena service still under the old name", async () => {
  const { root, home, serviceUnits } = serviceHome("1.2.3");
  try {
    assert.isUndefined(
      await serviceOwnerOf({ baseDir: home, serviceUnits: [], version: "1.2.3", now: 0 }),
    );
    assert.equal(
      await serviceOwnerOf({
        baseDir: home,
        serviceUnits: [],
        legacyServiceUnits: serviceUnits,
        version: "1.2.3",
        now: 0,
      }),
      "legacy",
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

const legacyServiceHome = () => {
  const userHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ssh-legacy-update-"));
  const legacyHome = NodePath.join(userHome, ".t3");
  const source = NodePath.join(userHome, ".ahrena-code", "runtime", "versions", "1.2.3");
  NodeFS.mkdirSync(source, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(source, "t3"), "#!/bin/sh\n", { mode: 0o755 });
  NodeFS.writeFileSync(NodePath.join(source, ".install-complete"), "1.2.3");
  NodeFS.mkdirSync(NodePath.join(legacyHome, "userdata"), { recursive: true });
  const dbPath = NodePath.join(legacyHome, "userdata", "statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(dbPath);
  db.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('kept');");
  db.close();
  const unitPath = NodePath.join(userHome, "t3code.service");
  NodeFS.writeFileSync(
    unitPath,
    renderBootServiceUnit({
      program: [`${legacyHome}/runtime/versions/0.14.0/t3`, "__service-launcher"],
      baseDir: legacyHome,
      logPath: `${legacyHome}/logs/boot-service.log`,
      unitPath,
    }),
  );
  return { userHome, legacyHome, dbPath, legacyServiceUnits: [{ path: unitPath }] };
};

it("#1304/AC-2 stages the runtime in the legacy home and backs its database up before installing", async () => {
  const { userHome, legacyHome, dbPath, legacyServiceUnits } = legacyServiceHome();
  const calls: Array<{ command: string; args: ReadonlyArray<string>; backups: number }> = [];
  const backupDir = NodePath.join(userHome, ".t3-backups");
  try {
    const result = await updateLegacyService({
      userHome,
      baseDir: legacyHome,
      version: "1.2.3",
      platform: "linux",
      legacyServiceUnits,
      logPath: NodePath.join(userHome, "service.log"),
      run: async (command, args) => {
        calls.push({ command, args, backups: NodeFS.readdirSync(backupDir).length });
        return 0;
      },
    });
    const staged = NodePath.join(legacyHome, "runtime", "versions", "1.2.3");
    assert.equal(NodeFS.readFileSync(NodePath.join(staged, ".install-complete"), "utf8"), "1.2.3");
    assert.isTrue(NodeFS.statSync(NodePath.join(staged, "t3")).isFile());
    assert.equal(result?.home, NodePath.join(userHome, ".ahrena-code"));
    assert.equal(NodePath.dirname(result?.backupPath ?? ""), NodeFS.realpathSync(backupDir));
    const [backup] = NodeFS.readdirSync(backupDir);
    assert.match(backup ?? "", /^statev2-before-1\.2\.3-.+\.sqlite$/);
    const copy = new NodeSqlite.DatabaseSync(NodePath.join(backupDir, backup ?? ""), {
      readOnly: true,
    });
    try {
      assert.deepEqual(copy.prepare("PRAGMA integrity_check").get(), { integrity_check: "ok" });
      assert.deepEqual(copy.prepare("SELECT body FROM notes").get(), { body: "kept" });
    } finally {
      copy.close();
    }
    assert.isTrue(NodeFS.existsSync(dbPath));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.backups, 1);
  } finally {
    NodeFS.rmSync(userHome, { recursive: true, force: true });
  }
});

it("#1304/AC-3 installs from a transient unit outside the legacy one", async () => {
  const { userHome, legacyHome, legacyServiceUnits } = legacyServiceHome();
  const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
  try {
    await updateLegacyService({
      userHome,
      baseDir: legacyHome,
      version: "1.2.3",
      platform: "linux",
      legacyServiceUnits,
      logPath: NodePath.join(userHome, "service.log"),
      run: async (command, args) => {
        calls.push({ command, args });
        return 0;
      },
    });
    assert.equal(calls[0]?.command, "systemd-run");
    const args = calls[0]?.args ?? [];
    assert.includeMembers([...args], ["--user", "--collect", "--setenv=T3_BOOT_SERVICE_UNIT="]);
    const realLegacyHome = NodeFS.realpathSync(legacyHome);
    assert.deepEqual(args.slice(-5), [
      NodePath.join(realLegacyHome, "runtime", "versions", "1.2.3", "t3"),
      "service",
      "install",
      "--base-dir",
      realLegacyHome,
    ]);
  } finally {
    NodeFS.rmSync(userHome, { recursive: true, force: true });
  }
});

it("leaves a home no legacy service holds to the plain install", async () => {
  const { userHome, legacyHome } = legacyServiceHome();
  const run = async () => 0;
  try {
    for (const input of [
      { baseDir: legacyHome, platform: "linux" as const, legacyServiceUnits: [] },
      {
        baseDir: NodePath.join(userHome, ".ahrena-code"),
        platform: "linux" as const,
        legacyServiceUnits: [],
      },
      { baseDir: legacyHome, platform: "darwin" as const, legacyServiceUnits: [] },
    ]) {
      assert.isUndefined(
        await updateLegacyService({
          ...input,
          userHome,
          version: "1.2.3",
          logPath: NodePath.join(userHome, "service.log"),
          run,
        }),
      );
    }
    assert.isFalse(NodeFS.existsSync(NodePath.join(legacyHome, "runtime")));
  } finally {
    NodeFS.rmSync(userHome, { recursive: true, force: true });
  }
});

it("#1314/AC-2 names a boot service being installed for the home before its unit is written", async () => {
  const { root, home } = serviceHome("1.2.3");
  try {
    const restartPending = NodePath.join(home, "runtime", ".restart-pending");
    NodeFS.writeFileSync(restartPending, "1.2.3\n");
    const markedAt = NodeFS.statSync(restartPending).mtimeMs;
    assert.equal(
      await serviceOwnerOf({
        baseDir: home,
        serviceUnits: [],
        version: "1.2.3",
        now: markedAt + 1_000,
      }),
      "installing",
    );
    // A mark an install left long ago, with no unit since, no longer holds the home.
    assert.isUndefined(
      await serviceOwnerOf({
        baseDir: home,
        serviceUnits: [],
        version: "1.2.3",
        now: markedAt + 60 * 60 * 1000,
      }),
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
