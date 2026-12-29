// oxlint-disable effecttsgo/node-builtin-import -- the migration under test is plain Node, so the tests build temporary homes with node:fs
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { assert, it } from "@effect/vitest";

import {
  defaultHomeOf,
  LEGACY_HOME_JOURNAL_FILE,
  migrateLegacyHome,
  rewriteServiceUnitHome,
} from "./legacyHome.ts";

const makeUserHome = () => {
  const userHome = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "legacy-home-test-")),
  );
  return {
    userHome,
    home: NodePath.join(userHome, ".ahrena-code"),
    legacy: NodePath.join(userHome, ".t3"),
    [Symbol.dispose]: () => {
      NodeFS.chmodSync(userHome, 0o700);
      NodeFS.rmSync(userHome, { recursive: true, force: true });
    },
  };
};

const write = (file: string, contents: string) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, contents);
};

const read = (file: string) => NodeFS.readFileSync(file, "utf8");

const withServerState = (directory: string, marker: string) =>
  write(NodePath.join(directory, "userdata", "statev2.sqlite"), marker);

const LOCK_FILES = new Set([".legacy-home-migration.lock", "server-owner.sqlite"]);

/** Every file under `directory` but the migration's and servers' locks, with its contents. */
const tree = (directory: string): Record<string, string> => {
  const files: Record<string, string> = {};
  for (const entry of NodeFS.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || LOCK_FILES.has(entry.name)) continue;
    const file = NodePath.join(entry.parentPath, entry.name);
    files[NodePath.relative(directory, file)] = read(file);
  }
  return files;
};

const notHeld = () => Promise.resolve(false);

it("#938/AC-2 moves every file of ~/.t3 into ~/.ahrena-code and links ~/.t3 to it", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  write(NodePath.join(homes.legacy, "userdata", "settings.json"), "{}");
  write(NodePath.join(homes.legacy, "runtime", "versions", "0.12.1", "t3"), "binary");
  write(NodePath.join(homes.legacy, "secrets", "key"), "secret");

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "migrated");
  assert.equal(result.home, homes.home);
  assert.deepEqual(tree(homes.home), {
    "userdata/statev2.sqlite": "legacy-db",
    "userdata/settings.json": "{}",
    "runtime/versions/0.12.1/t3": "binary",
    "secrets/key": "secret",
  });
  assert.isTrue(NodeFS.lstatSync(homes.legacy).isSymbolicLink());
  assert.equal(NodeFS.realpathSync(homes.legacy), homes.home);
});

it("#938/AC-3 uses ~/.ahrena-code and leaves ~/.t3 untouched when both hold server state", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  write(NodePath.join(homes.legacy, "runtime", "service-state.json"), "{}");
  withServerState(homes.home, "home-db");
  const legacyBefore = tree(homes.legacy);
  const homeBefore = tree(homes.home);

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "kept-both");
  assert.equal(result.home, homes.home);
  assert.include(result.warning, homes.legacy);
  assert.include(result.warning, homes.home);
  assert.isFalse(NodeFS.lstatSync(homes.legacy).isSymbolicLink());
  assert.deepEqual(tree(homes.legacy), legacyBefore);
  assert.deepEqual(tree(homes.home), homeBefore);
});

it("#938/AC-4 leaves ~/.t3 in place while a server or boot service holds it", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  const before = tree(homes.legacy);

  const held = await migrateLegacyHome({
    userHome: homes.userHome,
    legacyHeld: (legacy) => Promise.resolve(legacy === homes.legacy),
  });
  assert.equal(held.status, "legacy-held");
  assert.equal(held.home, homes.legacy);

  // A server that starts between the check and the move still holds the ownership lock.
  const lockPath = NodePath.join(homes.legacy, "userdata", "server-owner.sqlite");
  const owner = new NodeSqlite.DatabaseSync(lockPath);
  owner.exec("BEGIN EXCLUSIVE;");
  try {
    const locked = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
    assert.equal(locked.status, "legacy-held");
    assert.equal(locked.home, homes.legacy);
  } finally {
    owner.close();
  }

  assert.isFalse(NodeFS.lstatSync(homes.legacy).isSymbolicLink());
  assert.deepEqual(tree(homes.legacy), before);
});

it("#938/AC-6 changes nothing on a start after a completed migration", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
  const after = tree(homes.home);
  const link = NodeFS.readlinkSync(homes.legacy);

  const again = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(again.status, "already-migrated");
  assert.equal(again.home, homes.home);
  assert.deepEqual(tree(homes.home), after);
  assert.equal(NodeFS.readlinkSync(homes.legacy), link);
});

it("#938/AC-8 moves ~/.t3 into a ~/.ahrena-code holding other files and keeps the replaced ones aside", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  write(NodePath.join(homes.legacy, "runtime", "service-state.json"), "legacy-state");
  write(NodePath.join(homes.legacy, "ssh-launch", "key", "port"), "3773");
  write(NodePath.join(homes.home, "runtime", "versions", "0.13.0", "t3"), "new-binary");
  write(NodePath.join(homes.home, "runtime", "service-state.json"), "home-state");
  write(NodePath.join(homes.home, "ssh-launch", "key", "port"), "5999");
  write(NodePath.join(homes.home, "ssh-launch", "other", "port"), "6000");

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "migrated");
  assert.deepEqual(tree(homes.home), {
    "userdata/statev2.sqlite": "legacy-db",
    "runtime/service-state.json": "legacy-state",
    "runtime/versions/0.13.0/t3": "new-binary",
    "ssh-launch/key/port": "3773",
    "ssh-launch/other/port": "6000",
    ".pre-migration/runtime/service-state.json": "home-state",
    ".pre-migration/ssh-launch/key/port": "5999",
  });
  assert.equal(NodeFS.realpathSync(homes.legacy), homes.home);
});

it("#938/AC-9 resumes an interrupted migration from its journal and links ~/.t3 only at the end", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  write(NodePath.join(homes.legacy, "runtime", "service-state.json"), "legacy-state");
  write(NodePath.join(homes.legacy, "secrets", "key"), "secret");
  write(NodePath.join(homes.home, "runtime", "versions", "0.13.0", "t3"), "new-binary");
  // An entry the move cannot take stops the run midway, as a full disk or a kill would.
  const legacyRuntime = NodePath.join(homes.legacy, "runtime");
  NodeFS.chmodSync(legacyRuntime, 0o500);
  try {
    await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld }).then(
      () => assert.fail("the interrupted migration reported success"),
      () => undefined,
    );
  } finally {
    NodeFS.chmodSync(legacyRuntime, 0o700);
  }
  assert.isTrue(NodeFS.existsSync(NodePath.join(homes.home, LEGACY_HOME_JOURNAL_FILE)));
  assert.isFalse(NodeFS.lstatSync(homes.legacy).isSymbolicLink());

  // Once the database has moved, ~/.ahrena-code looks settled; the journal says otherwise.
  const legacyUserdata = NodePath.join(homes.legacy, "userdata");
  if (NodeFS.existsSync(legacyUserdata)) {
    NodeFS.renameSync(legacyUserdata, NodePath.join(homes.home, "userdata"));
  }
  const resumed = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(resumed.status, "migrated");
  assert.deepEqual(tree(homes.home), {
    "userdata/statev2.sqlite": "legacy-db",
    "runtime/service-state.json": "legacy-state",
    "runtime/versions/0.13.0/t3": "new-binary",
    "secrets/key": "secret",
  });
  assert.equal(NodeFS.realpathSync(homes.legacy), homes.home);
});

it("#938/AC-11 resolves the default home without migrating", () => {
  using homes = makeUserHome();
  assert.equal(defaultHomeOf(homes.userHome), homes.home);
  withServerState(homes.legacy, "legacy-db");
  assert.equal(defaultHomeOf(homes.userHome), homes.legacy);
  withServerState(homes.home, "home-db");
  assert.equal(defaultHomeOf(homes.userHome), homes.home);
});

it("#938/AC-5 points a unit's home, program and log at ~/.ahrena-code", () => {
  const unit = [
    "Environment=T3CODE_HOME=/home/me/.t3",
    "ExecStart=/home/me/.t3/runtime/versions/0.12.1/t3 __service-launcher",
    "StandardOutput=append:/home/me/.t3/userdata/logs/boot-service.log",
    "WorkingDirectory=/home/me/.t3-elsewhere",
  ].join("\n");
  assert.equal(
    rewriteServiceUnitHome(unit, "/home/me/.t3", "/home/me/.ahrena-code"),
    [
      "Environment=T3CODE_HOME=/home/me/.ahrena-code",
      "ExecStart=/home/me/.ahrena-code/runtime/versions/0.12.1/t3 __service-launcher",
      "StandardOutput=append:/home/me/.ahrena-code/userdata/logs/boot-service.log",
      "WorkingDirectory=/home/me/.t3-elsewhere",
    ].join("\n"),
  );
  assert.equal(
    rewriteServiceUnitHome(
      "<key>T3CODE_HOME</key>\n<string>/Users/me/.t3</string>",
      "/Users/me/.t3",
      "/Users/me/.ahrena-code",
    ),
    "<key>T3CODE_HOME</key>\n<string>/Users/me/.ahrena-code</string>",
  );
});
