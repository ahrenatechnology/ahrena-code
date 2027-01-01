// oxlint-disable effecttsgo/node-builtin-import -- the migration under test is plain Node, so the tests build temporary homes with node:fs
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { assert, it } from "@effect/vitest";

import {
  defaultHomeOf,
  LEGACY_HOME_JOURNAL_FILE,
  LEGACY_HOME_MIGRATED_FILE,
  migrateLegacyHome,
  namedLegacyHomeOf,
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

const MIGRATED_RECORD = `${JSON.stringify({ checkoutRepair: 1 })}\n`;

const absent = (path: string) => NodeFS.lstatSync(path, { throwIfNoEntry: false }) === undefined;

it("#1051/AC-1 moves every entry of ~/.t3 into ~/.ahrena-code and leaves no ~/.t3", async () => {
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
    [LEGACY_HOME_MIGRATED_FILE]: MIGRATED_RECORD,
  });
  assert.isTrue(absent(homes.legacy));
});

it("#1051/AC-2 merges both homes into ~/.ahrena-code, keeps the replaced files aside, and leaves no ~/.t3", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  write(NodePath.join(homes.legacy, "runtime", "service-state.json"), "legacy-state");
  write(NodePath.join(homes.legacy, "ssh-launch", "key", "port"), "3773");
  withServerState(homes.home, "home-db");
  write(NodePath.join(homes.home, "runtime", "versions", "0.13.0", "t3"), "new-binary");
  write(NodePath.join(homes.home, "runtime", "service-state.json"), "home-state");
  write(NodePath.join(homes.home, "ssh-launch", "key", "port"), "5999");
  write(NodePath.join(homes.home, "ssh-launch", "other", "port"), "6000");

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "migrated");
  assert.equal(result.home, homes.home);
  assert.deepEqual(tree(homes.home), {
    "userdata/statev2.sqlite": "legacy-db",
    "runtime/service-state.json": "legacy-state",
    "runtime/versions/0.13.0/t3": "new-binary",
    "ssh-launch/key/port": "3773",
    "ssh-launch/other/port": "6000",
    ".pre-migration/userdata/statev2.sqlite": "home-db",
    ".pre-migration/runtime/service-state.json": "home-state",
    ".pre-migration/ssh-launch/key/port": "5999",
    [LEGACY_HOME_MIGRATED_FILE]: MIGRATED_RECORD,
  });
  assert.isTrue(absent(homes.legacy));
});

it("#1051/AC-3 never reads, moves or links a ~/.t3 created after the migration", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
  const after = tree(homes.home);
  withServerState(homes.legacy, "t3-code-db");
  const t3Code = tree(homes.legacy);
  const legacyHeld = () => Promise.reject(new Error("~/.t3 was looked at"));

  const again = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld });

  assert.equal(again.status, "already-migrated");
  assert.equal(again.home, homes.home);
  assert.deepEqual(tree(homes.home), after);
  assert.isFalse(NodeFS.lstatSync(homes.legacy).isSymbolicLink());
  assert.deepEqual(tree(homes.legacy), t3Code);
  assert.equal(defaultHomeOf(homes.userHome), homes.home);
});

it("#1051/AC-3 records a first start without ~/.t3, so a later ~/.t3 is never moved", async () => {
  using homes = makeUserHome();
  const first = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
  assert.equal(first.status, "no-legacy-home");
  withServerState(homes.legacy, "t3-code-db");

  const again = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(again.status, "already-migrated");
  assert.deepEqual(tree(homes.legacy), { "userdata/statev2.sqlite": "t3-code-db" });
  assert.equal(defaultHomeOf(homes.userHome), homes.home);
});

it("#1051/AC-3 removes the ~/.t3 link an earlier migration left and touches nothing behind it", async () => {
  using homes = makeUserHome();
  withServerState(homes.home, "home-db");
  NodeFS.symlinkSync(homes.home, homes.legacy, "dir");
  const legacyHeld = (legacy: string) => Promise.resolve(legacy === homes.legacy);

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld });

  assert.equal(result.home, homes.home);
  assert.isTrue(absent(homes.legacy));
  assert.deepEqual(tree(homes.home), {
    "userdata/statev2.sqlite": "home-db",
    [LEGACY_HOME_MIGRATED_FILE]: MIGRATED_RECORD,
  });
});

it("#1051/AC-4 serves from ~/.ahrena-code and moves nothing while something holds ~/.t3, then migrates once it is free", async () => {
  using homes = makeUserHome();
  withServerState(homes.legacy, "legacy-db");
  const before = tree(homes.legacy);

  const held = await migrateLegacyHome({
    userHome: homes.userHome,
    legacyHeld: (legacy) => Promise.resolve(legacy === homes.legacy),
  });
  assert.equal(held.status, "legacy-held");
  assert.equal(held.home, homes.home);

  // A server that starts between the check and the move still holds the ownership lock.
  const lockPath = NodePath.join(homes.legacy, "userdata", "server-owner.sqlite");
  const owner = new NodeSqlite.DatabaseSync(lockPath);
  owner.exec("BEGIN EXCLUSIVE;");
  try {
    const locked = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
    assert.equal(locked.status, "legacy-held");
    assert.equal(locked.home, homes.home);
  } finally {
    owner.close();
  }

  assert.isFalse(NodeFS.lstatSync(homes.legacy).isSymbolicLink());
  assert.deepEqual(tree(homes.legacy), before);
  assert.isFalse(NodeFS.existsSync(NodePath.join(homes.home, LEGACY_HOME_MIGRATED_FILE)));
  assert.equal(defaultHomeOf(homes.userHome), homes.home);

  const freed = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
  assert.equal(freed.status, "migrated");
  assert.equal(read(NodePath.join(homes.home, "userdata", "statev2.sqlite")), "legacy-db");
  assert.isTrue(absent(homes.legacy));
});

it("#1051/AC-5 resumes an interrupted migration from its journal and removes ~/.t3 only at the end", async () => {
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
  assert.isTrue(NodeFS.lstatSync(homes.legacy).isDirectory());
  assert.isFalse(NodeFS.existsSync(NodePath.join(homes.home, LEGACY_HOME_MIGRATED_FILE)));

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
    [LEGACY_HOME_MIGRATED_FILE]: MIGRATED_RECORD,
  });
  assert.isTrue(absent(homes.legacy));
});

it("#1298/AC-5 renames the T3CODE_ entries of the moved service.env to AHRENA_CODE_", async () => {
  using homes = makeUserHome();
  write(NodePath.join(homes.legacy, "runtime", "service-state.json"), "{}");
  write(
    NodePath.join(homes.legacy, "service.env"),
    "T3CODE_LAN=true\nT3CODE_HOST=0.0.0.0\nAHRENA_CODE_HOST=127.0.0.2\nOTHER=1\n",
  );
  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
  assert.equal(
    read(NodePath.join(homes.home, "service.env")),
    "AHRENA_CODE_LAN=true\nT3CODE_HOST=0.0.0.0\nAHRENA_CODE_HOST=127.0.0.2\nOTHER=1\n",
  );
});

it("#1314/AC-3 moves a legacy port 3773 in the moved service.env to 3780 and keeps any other port", async () => {
  using homes = makeUserHome();
  write(NodePath.join(homes.legacy, "runtime", "service-state.json"), "{}");
  write(NodePath.join(homes.legacy, "service.env"), "T3CODE_PORT=3773\nOTHER_PORT=3773\n");
  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
  assert.equal(
    read(NodePath.join(homes.home, "service.env")),
    "AHRENA_CODE_PORT=3780\nOTHER_PORT=3773\n",
  );

  using kept = makeUserHome();
  write(NodePath.join(kept.legacy, "runtime", "service-state.json"), "{}");
  write(
    NodePath.join(kept.legacy, "service.env"),
    "T3CODE_PORT=4000\nAHRENA_CODE_PORT= 37730\nAHRENA_CODE_HOST=127.0.0.1\n",
  );
  await migrateLegacyHome({ userHome: kept.userHome, legacyHeld: notHeld });
  assert.equal(
    read(NodePath.join(kept.home, "service.env")),
    "T3CODE_PORT=4000\nAHRENA_CODE_PORT= 37730\nAHRENA_CODE_HOST=127.0.0.1\n",
  );

  using both = makeUserHome();
  write(NodePath.join(both.legacy, "runtime", "service-state.json"), "{}");
  write(NodePath.join(both.legacy, "service.env"), "T3CODE_PORT=3773\nAHRENA_CODE_PORT=3773\n");
  await migrateLegacyHome({ userHome: both.userHome, legacyHeld: notHeld });
  assert.equal(
    read(NodePath.join(both.home, "service.env")),
    "T3CODE_PORT=3780\nAHRENA_CODE_PORT=3780\n",
  );
});

it("#1298/AC-6 brings back the ~/.t3 identity over the fresh one an orphan server left in ~/.ahrena-code", async () => {
  using homes = makeUserHome();
  for (const [directory, marker] of [
    [homes.legacy, "legacy"],
    [homes.home, "orphan"],
  ] as const) {
    withServerState(directory, `${marker}-db`);
    write(NodePath.join(directory, "userdata", "environment-id"), `${marker}-environment`);
    write(NodePath.join(directory, "userdata", "secrets", "server-signing-key"), `${marker}-key`);
  }

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "migrated");
  assert.equal(read(NodePath.join(homes.home, "userdata", "environment-id")), "legacy-environment");
  assert.equal(read(NodePath.join(homes.home, "userdata", "statev2.sqlite")), "legacy-db");
  assert.equal(
    read(NodePath.join(homes.home, "userdata", "secrets", "server-signing-key")),
    "legacy-key",
  );
  assert.equal(
    read(NodePath.join(homes.home, ".pre-migration", "userdata", "environment-id")),
    "orphan-environment",
  );
});

it("#938/AC-11 resolves a named ~/.t3 without migrating", () => {
  using homes = makeUserHome();
  assert.equal(namedLegacyHomeOf(homes.userHome), homes.home);
  withServerState(homes.legacy, "legacy-db");
  assert.equal(namedLegacyHomeOf(homes.userHome), homes.legacy);
  assert.equal(defaultHomeOf(homes.userHome), homes.home);
  withServerState(homes.home, "home-db");
  assert.equal(namedLegacyHomeOf(homes.userHome), homes.home);
});

it("#938/AC-5 points a unit's home, program and log at ~/.ahrena-code", () => {
  const unit = [
    "Environment=AHRENA_CODE_HOME=/home/me/.t3",
    "ExecStart=/home/me/.t3/runtime/versions/0.12.1/t3 __service-launcher",
    "StandardOutput=append:/home/me/.t3/userdata/logs/boot-service.log",
    "WorkingDirectory=/home/me/.t3-elsewhere",
  ].join("\n");
  assert.equal(
    rewriteServiceUnitHome(unit, "/home/me/.t3", "/home/me/.ahrena-code"),
    [
      "Environment=AHRENA_CODE_HOME=/home/me/.ahrena-code",
      "ExecStart=/home/me/.ahrena-code/runtime/versions/0.12.1/t3 __service-launcher",
      "StandardOutput=append:/home/me/.ahrena-code/userdata/logs/boot-service.log",
      "WorkingDirectory=/home/me/.t3-elsewhere",
    ].join("\n"),
  );
  assert.equal(
    rewriteServiceUnitHome(
      "<key>AHRENA_CODE_HOME</key>\n<string>/Users/me/.t3</string>",
      "/Users/me/.t3",
      "/Users/me/.ahrena-code",
    ),
    "<key>AHRENA_CODE_HOME</key>\n<string>/Users/me/.ahrena-code</string>",
  );
});

// A commit's hash covers its timestamp: fixtures built a second apart must still get one HEAD.
const FIXTURE_COMMIT_DATE = "2026-01-01T00:00:00Z";
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_AUTHOR_DATE: FIXTURE_COMMIT_DATE,
  GIT_COMMITTER_DATE: FIXTURE_COMMIT_DATE,
};

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, env: gitEnv, encoding: "utf8" },
  );

/** A repository under `~/Workspace` with one commit and a worktree under `~/.t3/worktrees`. */
const withLegacyWorktree = (userHome: string, name: string) => {
  const repository = NodePath.join(userHome, "Workspace", name);
  NodeFS.mkdirSync(repository, { recursive: true });
  git(repository, "init", "-q");
  git(repository, "commit", "-q", "--allow-empty", "-m", "init");
  const worktree = NodePath.join(userHome, ".t3", "worktrees", name, `t3-${name}`);
  git(repository, "worktree", "add", "-q", "-b", `wt-${name}`, worktree);
  return { repository, worktree };
};

const STATE_SCHEMA = `
  CREATE TABLE orchestration_v2_events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE TABLE orchestration_v2_projection_threads (
    thread_id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL
  );
`;

const withStateDatabase = (directory: string, worktreePaths: ReadonlyArray<string>) => {
  const file = NodePath.join(directory, "userdata", "statev2.sqlite");
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec(STATE_SCHEMA);
  worktreePaths.forEach((worktreePath, index) => {
    db.prepare(
      "INSERT INTO orchestration_v2_events (event_type, payload_json) VALUES ('thread.created', ?)",
    ).run(JSON.stringify({ threadId: `t${index}`, thread: { worktreePath } }));
    // Spacing the server would never write, so an untouched row shows it kept every byte.
    db.prepare(
      "INSERT INTO orchestration_v2_projection_threads (thread_id, payload_json) VALUES (?, ?)",
    ).run(`t${index}`, `{ "worktreePath" : ${JSON.stringify(worktreePath)} }`);
  });
  db.close();
};

const storedPayloads = (directory: string) => {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(directory, "userdata", "statev2.sqlite"));
  try {
    return {
      events: db
        .prepare("SELECT payload_json FROM orchestration_v2_events ORDER BY sequence")
        .all()
        .map((row) => String(row.payload_json)),
      threads: db
        .prepare("SELECT payload_json FROM orchestration_v2_projection_threads ORDER BY thread_id")
        .all()
        .map((row) => String(row.payload_json)),
    };
  } finally {
    db.close();
  }
};

const storedWorktreePaths = (directory: string) => {
  const { events, threads } = storedPayloads(directory);
  return {
    events: events.map((payload) => JSON.parse(payload).thread.worktreePath as string),
    threads: threads.map((payload) => JSON.parse(payload).worktreePath as string),
  };
};

const migrationRecord = (home: string) =>
  JSON.parse(read(NodePath.join(home, LEGACY_HOME_MIGRATED_FILE))) as {
    readonly skippedWorktrees?: ReadonlyArray<string>;
  };

it("#1099/AC-1 moves every stored worktreePath under ~/.t3 to the same path under ~/.ahrena-code", async () => {
  using homes = makeUserHome();
  const moved = NodePath.join(homes.legacy, "worktrees", "ahrena-code", "t3-1");
  withStateDatabase(homes.legacy, [moved]);

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  const expected = NodePath.join(homes.home, "worktrees", "ahrena-code", "t3-1");
  assert.deepEqual(storedWorktreePaths(homes.home), { events: [expected], threads: [expected] });
});

it("#1099/AC-3 leaves every stored path outside ~/.t3 byte-for-byte as it was", async () => {
  using homes = makeUserHome();
  const untouched = [
    NodePath.join(homes.userHome, "Workspace", "project"),
    NodePath.join(homes.userHome, ".t3-other", "worktrees", "x"),
    "/elsewhere/worktrees/x",
  ];
  withStateDatabase(homes.legacy, untouched);
  const before = storedPayloads(homes.legacy);

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.deepEqual(storedPayloads(homes.home), before);
});

it("#1099/AC-2 repairs each moved worktree so git lists it at its new path and not prunable", async () => {
  using homes = makeUserHome();
  const { repository, worktree } = withLegacyWorktree(homes.userHome, "repo");
  withServerState(homes.legacy, "legacy-db");

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  const listed = git(repository, "worktree", "list", "--porcelain");
  const movedTo = NodePath.join(homes.home, NodePath.relative(homes.legacy, worktree));
  assert.include(listed, `worktree ${movedTo}\n`);
  assert.notInclude(listed, "prunable");
  assert.notInclude(listed, homes.legacy);
});

it("#1099/AC-4 finishes a run that crashed between the move and the rewrite, and a rerun changes nothing", async () => {
  using clean = makeUserHome();
  using crashed = makeUserHome();
  for (const homes of [clean, crashed]) {
    withLegacyWorktree(homes.userHome, "repo");
    withStateDatabase(homes.legacy, [
      NodePath.join(homes.legacy, "worktrees", "repo", "t3-repo"),
      NodePath.join(homes.userHome, "Workspace", "repo"),
    ]);
  }
  await migrateLegacyHome({ userHome: clean.userHome, legacyHeld: notHeld });
  // The crash: the journal is written and ~/.t3 is moved, but nothing is rewritten yet.
  NodeFS.renameSync(crashed.legacy, crashed.home);
  NodeFS.writeFileSync(
    NodePath.join(crashed.home, LEGACY_HOME_JOURNAL_FILE),
    `${JSON.stringify({ from: crashed.legacy, to: crashed.home })}\n`,
  );

  await migrateLegacyHome({ userHome: crashed.userHome, legacyHeld: notHeld });
  const afterResume = storedPayloads(crashed.home);
  await migrateLegacyHome({ userHome: crashed.userHome, legacyHeld: notHeld });

  const relativeTo = (homes: typeof clean, text: string) => text.replaceAll(homes.userHome, "~");
  const stateOf = (homes: typeof clean) => ({
    payloads: relativeTo(homes, JSON.stringify(storedPayloads(homes.home))),
    worktrees: relativeTo(
      homes,
      git(NodePath.join(homes.userHome, "Workspace", "repo"), "worktree", "list", "--porcelain"),
    ),
    journal: absent(NodePath.join(homes.home, LEGACY_HOME_JOURNAL_FILE)),
  });
  assert.deepEqual(stateOf(crashed), stateOf(clean));
  assert.deepEqual(storedPayloads(crashed.home), afterResume);
});

it("#1099/AC-5 skips a worktree whose repository is gone, names it in the record, and completes", async () => {
  using homes = makeUserHome();
  const gone = withLegacyWorktree(homes.userHome, "gone");
  withLegacyWorktree(homes.userHome, "kept");
  NodeFS.rmSync(gone.repository, { recursive: true, force: true });

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "migrated");
  assert.deepEqual(migrationRecord(homes.home).skippedWorktrees, [
    NodePath.join(homes.home, NodePath.relative(homes.legacy, gone.worktree)),
  ]);
  assert.notInclude(
    git(NodePath.join(homes.userHome, "Workspace", "kept"), "worktree", "list", "--porcelain"),
    "prunable",
  );
});

const WIDE_STATE_SCHEMA = `
  CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, payload_json TEXT NOT NULL);
  CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT NOT NULL);
  CREATE TABLE orchestration_v2_projection_messages (
    message_id TEXT PRIMARY KEY,
    streaming INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL
  );
  CREATE TABLE checkpoint_refs (scope TEXT, cwd TEXT, PRIMARY KEY (scope, cwd)) WITHOUT ROWID;
  CREATE VIRTUAL TABLE orchestration_v2_message_search USING fts5(text, tokenize = 'trigram');
  CREATE TRIGGER orchestration_v2_message_search_update
  AFTER UPDATE ON orchestration_v2_projection_messages
  BEGIN
    DELETE FROM orchestration_v2_message_search WHERE rowid = old.rowid;
    INSERT INTO orchestration_v2_message_search (rowid, text)
    SELECT new.rowid, json_extract(new.payload_json, '$.text');
  END;
`;

/** A state database whose paths sit in tables no fixed list names, beside an FTS index. */
const withWideStateDatabase = (userHome: string, worktree: string, body: string) => {
  const file = NodePath.join(userHome, ".t3", "userdata", "statev2.sqlite");
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec(WIDE_STATE_SCHEMA);
  db.prepare("INSERT INTO orchestration_events (payload_json) VALUES (?)").run(
    JSON.stringify({ type: "thread.created", cwd: worktree, nested: [{ path: worktree }] }),
  );
  db.prepare("INSERT INTO projection_projects VALUES ('p1', ?)").run(
    NodePath.join(userHome, ".t3", "projects", "scratch"),
  );
  db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES ('m1', 0, ?)").run(
    JSON.stringify({ text: body }),
  );
  db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES ('m2', 0, ?)").run(
    JSON.stringify({ text: worktree }),
  );
  db.prepare(
    "INSERT INTO orchestration_v2_message_search (rowid, text) SELECT rowid, json_extract(payload_json, '$.text') FROM orchestration_v2_projection_messages",
  ).run();
  db.prepare("INSERT INTO checkpoint_refs VALUES ('s1', ?)").run(worktree);
  db.close();
};

/** Every text value under the legacy home in a plain table, as `table.column`. */
const legacyValuesIn = (home: string, legacy: string) => {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata", "statev2.sqlite"));
  try {
    const found: Array<string> = [];
    const tables = db
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all();
    for (const { name } of tables) {
      for (const { name: column } of db
        .prepare("SELECT name FROM pragma_table_info(?)")
        .all(String(name))) {
        const hits = db
          .prepare(
            `SELECT count(*) AS n FROM "${String(name)}" WHERE typeof("${String(column)}") = 'text' AND (instr("${String(column)}", ?) > 0)`,
          )
          .get(`"${legacy}/`);
        const plain = db
          .prepare(
            `SELECT count(*) AS n FROM "${String(name)}" WHERE substr("${String(column)}", 1, ?) = ?`,
          )
          .get(legacy.length + 1, `${legacy}/`);
        if (Number(hits?.n) + Number(plain?.n) > 0) found.push(`${String(name)}.${String(column)}`);
      }
    }
    return found;
  } finally {
    db.close();
  }
};

const searchTexts = (home: string) => {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata", "statev2.sqlite"));
  try {
    return db
      .prepare("SELECT text FROM orchestration_v2_message_search ORDER BY rowid")
      .all()
      .map((row) => String(row.text));
  } finally {
    db.close();
  }
};

const messageTexts = (home: string) => {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata", "statev2.sqlite"));
  try {
    return db
      .prepare("SELECT payload_json FROM orchestration_v2_projection_messages ORDER BY message_id")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)).text as string);
  } finally {
    db.close();
  }
};

it("#1146/AC-1 rewrites every text column outside FTS tables, and the index follows its triggers", async () => {
  using homes = makeUserHome();
  const worktree = NodePath.join(homes.legacy, "worktrees", "repo", "t3-1");
  withWideStateDatabase(homes.userHome, worktree, "plain body");

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.deepEqual(legacyValuesIn(homes.home, homes.legacy), []);
  const moved = NodePath.join(homes.home, "worktrees", "repo", "t3-1");
  assert.deepEqual(searchTexts(homes.home), ["plain body", moved]);
});

it("#1146/AC-2 leaves a path that only appears inside a longer text unchanged", async () => {
  using homes = makeUserHome();
  const worktree = NodePath.join(homes.legacy, "worktrees", "repo", "t3-1");
  const body = `I edited ${worktree}/src/index.ts for you`;
  withWideStateDatabase(homes.userHome, worktree, body);

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(messageTexts(homes.home)[0], body);
});

/** The folder Claude Code keeps a cwd's transcripts in. */
const claudeProjectOf = (configDir: string, cwd: string) =>
  NodePath.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

/** `~/.claude` and a second Claude home that a provider instance names in the settings. */
const withClaudeHomes = (userHome: string) => {
  const instanceHome = NodePath.join(userHome, "claude-work");
  write(
    NodePath.join(userHome, ".t3", "userdata", "settings.json"),
    JSON.stringify({
      providerInstances: {
        claudeWork: {
          driver: "claudeAgent",
          environment: [{ name: "CLAUDE_CONFIG_DIR", value: "~/claude-work", sensitive: false }],
        },
        codex: { driver: "codex", config: { homePath: "~/codex-home" } },
      },
    }),
  );
  return [NodePath.join(userHome, ".claude"), instanceHome];
};

const claudeClashes = (home: string) =>
  (
    JSON.parse(read(NodePath.join(home, LEGACY_HOME_MIGRATED_FILE))) as {
      readonly claudeProjectClashes?: ReadonlyArray<{ readonly from: string; readonly to: string }>;
    }
  ).claudeProjectClashes;

it("#1146/AC-3 renames each Claude home's transcript folder of a moved worktree to its new path", async () => {
  using homes = makeUserHome();
  const { worktree } = withLegacyWorktree(homes.userHome, "repo");
  const unmoved = NodePath.join(homes.userHome, "Workspace", "repo");
  const configDirs = withClaudeHomes(homes.userHome);
  for (const configDir of configDirs) {
    write(NodePath.join(claudeProjectOf(configDir, worktree), "session.jsonl"), configDir);
    write(NodePath.join(claudeProjectOf(configDir, unmoved), "other.jsonl"), "kept");
  }

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "migrated");
  const movedTo = NodePath.join(homes.home, NodePath.relative(homes.legacy, worktree));
  for (const configDir of configDirs) {
    assert.deepEqual(tree(claudeProjectOf(configDir, movedTo)), { "session.jsonl": configDir });
    assert.isTrue(absent(claudeProjectOf(configDir, worktree)));
    assert.deepEqual(tree(claudeProjectOf(configDir, unmoved)), { "other.jsonl": "kept" });
  }
});

it("#1146/AC-4 never overwrites a transcript folder already under the new name and names the clash", async () => {
  using homes = makeUserHome();
  const { worktree } = withLegacyWorktree(homes.userHome, "repo");
  const [claudeHome] = withClaudeHomes(homes.userHome);
  const movedTo = NodePath.join(homes.home, NodePath.relative(homes.legacy, worktree));
  const from = claudeProjectOf(claudeHome!, worktree);
  const to = claudeProjectOf(claudeHome!, movedTo);
  write(NodePath.join(from, "old.jsonl"), "old");
  write(NodePath.join(to, "new.jsonl"), "new");

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "migrated");
  assert.deepEqual(tree(from), { "old.jsonl": "old" });
  assert.deepEqual(tree(to), { "new.jsonl": "new" });
  assert.deepEqual(claudeClashes(homes.home), [{ from, to }]);
});

it("#1146/AC-5 a resume after a crash mid-step, and a rerun, end as one clean run", async () => {
  using clean = makeUserHome();
  using crashed = makeUserHome();
  for (const homes of [clean, crashed]) {
    const { worktree } = withLegacyWorktree(homes.userHome, "repo");
    withLegacyWorktree(homes.userHome, "lib");
    withWideStateDatabase(homes.userHome, worktree, `see ${worktree}/a.ts`);
    for (const configDir of withClaudeHomes(homes.userHome)) {
      write(NodePath.join(claudeProjectOf(configDir, worktree), "s.jsonl"), "s");
      write(
        NodePath.join(
          claudeProjectOf(configDir, worktree.replace(`${NodePath.sep}repo`, `${NodePath.sep}lib`)),
          "l.jsonl",
        ),
        "l",
      );
    }
  }
  await migrateLegacyHome({ userHome: clean.userHome, legacyHeld: notHeld });
  // The crash: ~/.t3 is moved and one transcript folder renamed, nothing else.
  NodeFS.renameSync(crashed.legacy, crashed.home);
  NodeFS.writeFileSync(
    NodePath.join(crashed.home, LEGACY_HOME_JOURNAL_FILE),
    `${JSON.stringify({ from: crashed.legacy, to: crashed.home })}\n`,
  );
  const crashedWorktree = NodePath.join(crashed.legacy, "worktrees", "repo", "t3-repo");
  NodeFS.renameSync(
    claudeProjectOf(NodePath.join(crashed.userHome, ".claude"), crashedWorktree),
    claudeProjectOf(
      NodePath.join(crashed.userHome, ".claude"),
      NodePath.join(crashed.home, "worktrees", "repo", "t3-repo"),
    ),
  );

  await migrateLegacyHome({ userHome: crashed.userHome, legacyHeld: notHeld });
  await migrateLegacyHome({ userHome: crashed.userHome, legacyHeld: notHeld });

  const stateOf = (homes: typeof clean) => {
    const encodedHome = homes.userHome.replace(/[^a-zA-Z0-9]/g, "-");
    const db = new NodeSqlite.DatabaseSync(NodePath.join(homes.home, "userdata", "statev2.sqlite"));
    try {
      const rows = ["orchestration_events", "projection_projects", "checkpoint_refs"].map((table) =>
        db.prepare(`SELECT * FROM ${table}`).all(),
      );
      return JSON.stringify({
        rows,
        messages: messageTexts(homes.home),
        search: searchTexts(homes.home),
        claude: ["claude-work", ".claude"].map((dir) =>
          Object.keys(tree(NodePath.join(homes.userHome, dir))).toSorted(),
        ),
        record: read(NodePath.join(homes.home, LEGACY_HOME_MIGRATED_FILE)),
      })
        .replaceAll(homes.userHome, "~")
        .replaceAll(encodedHome, "~");
    } finally {
      db.close();
    }
  };
  assert.equal(stateOf(crashed), stateOf(clean));
  assert.isTrue(absent(NodePath.join(crashed.home, LEGACY_HOME_JOURNAL_FILE)));
});

/** A checkout of `~/Workspace/<repository>` at `~/.t3/worktrees/<project>/<session>/<repository>`. */
const withLegacySessionCheckout = (userHome: string, session: string, name: string) => {
  const repository = NodePath.join(userHome, "Workspace", name);
  NodeFS.mkdirSync(repository, { recursive: true });
  git(repository, "init", "-q");
  git(repository, "commit", "-q", "--allow-empty", "-m", "init");
  const worktree = NodePath.join(userHome, ".t3", "worktrees", "platform", session, name);
  git(repository, "worktree", "add", "-q", "-b", `wt-${session}-${name}`, worktree);
  return { repository, worktree };
};

/** A legacy worktree whose repository has the submodule `vendor/framework`, checked out in it. */
const withLegacySubmoduleWorktree = (userHome: string, name: string) => {
  const library = NodePath.join(userHome, "Workspace", `${name}-framework`);
  NodeFS.mkdirSync(library, { recursive: true });
  git(library, "init", "-q");
  git(library, "commit", "-q", "--allow-empty", "-m", "init");
  const repository = NodePath.join(userHome, "Workspace", name);
  NodeFS.mkdirSync(repository, { recursive: true });
  git(repository, "init", "-q");
  git(repository, "commit", "-q", "--allow-empty", "-m", "init");
  git(
    repository,
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    "-q",
    library,
    "vendor/framework",
  );
  git(repository, "commit", "-q", "-m", "framework");
  const worktree = NodePath.join(userHome, ".t3", "worktrees", name, `t3-${name}`);
  git(repository, "worktree", "add", "-q", "-b", `wt-${name}`, worktree);
  git(worktree, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
  const submoduleConfig = NodePath.join(
    repository,
    ".git",
    "worktrees",
    `t3-${name}`,
    "modules",
    "vendor",
    "framework",
    "config",
  );
  return { repository, worktree, submoduleConfig };
};

const coreWorktreeOf = (config: string) => {
  const gitDir = NodePath.dirname(config);
  // Outside the submodule's git dir, whose stale core.worktree would stop git before it reads.
  const value = git(NodeOS.tmpdir(), "config", "--file", config, "--get", "core.worktree").trim();
  return { value, resolved: NodePath.resolve(gitDir, value) };
};

const movedPath = (homes: ReturnType<typeof makeUserHome>, path: string) =>
  NodePath.join(homes.home, NodePath.relative(homes.legacy, path));

it("#1361/AC-1 repairs a session's checkouts three levels down, so git lists each at its new path and none prunable", async () => {
  using homes = makeUserHome();
  const checkouts = [
    withLegacySessionCheckout(homes.userHome, "t3-session", "backstage"),
    withLegacySessionCheckout(homes.userHome, "t3-session", "agents"),
  ];

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  for (const { repository, worktree } of checkouts) {
    const listed = git(repository, "worktree", "list", "--porcelain");
    assert.include(listed, `worktree ${movedPath(homes, worktree)}\n`);
    assert.notInclude(listed, "prunable");
    assert.notInclude(listed, homes.legacy);
  }
});

it("#1361/AC-2 points a moved checkout's submodule at the same place under the new home, and git status succeeds", async () => {
  using homes = makeUserHome();
  const { worktree, submoduleConfig } = withLegacySubmoduleWorktree(homes.userHome, "agents");
  assert.equal(
    coreWorktreeOf(submoduleConfig).resolved,
    NodePath.join(worktree, "vendor", "framework"),
  );

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  const { value, resolved } = coreWorktreeOf(submoduleConfig);
  assert.equal(resolved, NodePath.join(movedPath(homes, worktree), "vendor", "framework"));
  assert.isFalse(NodePath.isAbsolute(value));
  git(movedPath(homes, worktree), "status", "--porcelain=2");
});

it("#1361/AC-3 repairs a machine migrated before this fix on its next start, moves no home again, and a rerun changes nothing", async () => {
  using homes = makeUserHome();
  const session = withLegacySessionCheckout(homes.userHome, "t3-session", "backstage");
  const submodule = withLegacySubmoduleWorktree(homes.userHome, "agents");
  // The state an older migration left: the home moved, the two-level worktree repaired, the rest not.
  NodeFS.renameSync(homes.legacy, homes.home);
  git(movedPath(homes, submodule.worktree), "worktree", "repair");
  const clash = { from: "/a", to: "/b" };
  write(
    NodePath.join(homes.home, LEGACY_HOME_MIGRATED_FILE),
    `${JSON.stringify({ claudeProjectClashes: [clash] })}\n`,
  );
  withServerState(homes.legacy, "t3-code-db");

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(result.status, "already-migrated");
  assert.deepEqual(tree(homes.legacy), { "userdata/statev2.sqlite": "t3-code-db" });
  const listed = git(session.repository, "worktree", "list", "--porcelain");
  assert.include(listed, `worktree ${movedPath(homes, session.worktree)}\n`);
  assert.notInclude(listed, "prunable");
  git(movedPath(homes, submodule.worktree), "status", "--porcelain=2");
  assert.deepEqual(claudeClashes(homes.home), [clash]);

  const stateOf = () => ({
    record: read(NodePath.join(homes.home, LEGACY_HOME_MIGRATED_FILE)),
    submodule: read(submodule.submoduleConfig),
    worktrees: [session, submodule].map(({ repository }) =>
      git(repository, "worktree", "list", "--porcelain"),
    ),
    home: tree(homes.home),
  });
  const repaired = stateOf();
  const again = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });
  assert.equal(again.status, "already-migrated");
  assert.deepEqual(again.skippedWorktrees ?? [], []);
  assert.deepEqual(stateOf(), repaired);
});

it("#1361/AC-4 returns each checkout it cannot repair, so the launcher can warn about it", async () => {
  using homes = makeUserHome();
  const gone = withLegacySessionCheckout(homes.userHome, "t3-session", "gone");
  withLegacySessionCheckout(homes.userHome, "t3-session", "kept");
  NodeFS.rmSync(gone.repository, { recursive: true, force: true });

  const result = await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.deepEqual(result.skippedWorktrees, [movedPath(homes, gone.worktree)]);
  assert.deepEqual(migrationRecord(homes.home).skippedWorktrees, [movedPath(homes, gone.worktree)]);
});

it("#1361/AC-5 leaves a submodule whose worktree never was in the legacy home byte-for-byte unchanged", async () => {
  using homes = makeUserHome();
  const { submoduleConfig } = withLegacySubmoduleWorktree(homes.userHome, "agents");
  git(
    homes.userHome,
    "config",
    "--file",
    submoduleConfig,
    "core.worktree",
    NodePath.join(homes.userHome, ".t3-other", "framework"),
  );
  const before = read(submoduleConfig);

  await migrateLegacyHome({ userHome: homes.userHome, legacyHeld: notHeld });

  assert.equal(read(submoduleConfig), before);
});
