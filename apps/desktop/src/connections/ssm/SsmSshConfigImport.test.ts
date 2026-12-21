// oxlint-disable effecttsgo/node-builtin-import -- the import reads a real ssh config from a temporary home
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { installProxyLauncher } from "./proxy/SsmProxyLauncher.ts";
import { importSshConfig } from "./SsmSshConfigImport.ts";

const request = { sessionId: "acme", region: "sa-east-1" } as const;
const INSTANCE = "i-0123456789abcdef0";

const environmentIn = (
  home: string,
  patch: Partial<Record<string, unknown>> = {},
): DesktopEnvironment.DesktopEnvironment["Service"] =>
  ({
    isPackaged: true,
    platform: "darwin",
    homeDirectory: home,
    resourcesPath: "/App/Contents/Resources",
    baseDir: NodePath.join(home, ".ahrena-code"),
    dirname: "/App/Contents/Resources/app.asar/apps/desktop/dist-electron",
    appImagePath: Option.none(),
    path: NodePath,
    ...patch,
  }) as unknown as DesktopEnvironment.DesktopEnvironment["Service"]; // The service has dozens of members and the import reads only these.

const withHome = <A, E, R>(use: (home: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ssm-sshcfg-"))),
    use,
    (home) => Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
  );

const writeConfig = (home: string, text: string) => {
  NodeFS.mkdirSync(NodePath.join(home, ".ssh"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(home, ".ssh", "config"), text);
};

describe("#444/AC-8 importing from ~/.ssh/config", () => {
  it.effect("#444/AC-8 reads the hosts and gives the single ProxyCommand line to paste", () =>
    withHome((home) =>
      Effect.gen(function* () {
        writeConfig(home, `Host box\n  HostName ${INSTANCE}\n  User ubuntu\n`);
        const before = NodeFS.readFileSync(NodePath.join(home, ".ssh", "config"), "utf8");
        const installed = yield* installProxyLauncher(environmentIn(home));
        assert.isTrue(Option.isSome(installed));
        const result = yield* importSshConfig(environmentIn(home), true, request);
        assert.equal(result.status, "ok");
        assert.deepEqual(
          result.hosts.map((host) => host.alias),
          ["box"],
        );
        const launcher = NodePath.join(home, ".ahrena-code", "bin", "ahrena-ssm-proxy");
        assert.equal(result.proxyCommand, `ProxyCommand '${launcher}' '%h' '%p' acme sa-east-1`);
        assert.equal(NodeFS.readFileSync(NodePath.join(home, ".ssh", "config"), "utf8"), before);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("#521/AC-4 follows an Include, so the hosts of an included file are imported", () =>
    withHome((home) =>
      Effect.gen(function* () {
        writeConfig(home, "Include ~/.ssh/extra.conf\n");
        NodeFS.writeFileSync(
          NodePath.join(home, ".ssh", "extra.conf"),
          `Host included\n  HostName ${INSTANCE}\n  User ubuntu\n`,
        );
        const result = yield* importSshConfig(environmentIn(home), true, request);
        assert.deepEqual(
          result.hosts.map((host) => host.alias),
          ["included"],
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("#444/AC-8 says missing, not an error, when the file does not exist", () =>
    withHome((home) =>
      Effect.gen(function* () {
        const result = yield* importSshConfig(environmentIn(home), true, request);
        assert.equal(result.status, "missing");
        assert.deepEqual(result.hosts, []);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("#444/AC-8 says unreadable when the path is not a file", () =>
    withHome((home) =>
      Effect.gen(function* () {
        NodeFS.mkdirSync(NodePath.join(home, ".ssh", "config"), { recursive: true });
        const result = yield* importSshConfig(environmentIn(home), true, request);
        assert.equal(result.status, "unreadable");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("#444/AC-8 refuses a file larger than 1 MB without reading it", () =>
    withHome((home) =>
      Effect.gen(function* () {
        writeConfig(home, `# ${"x".repeat(1_000_001)}\n`);
        const result = yield* importSshConfig(environmentIn(home), true, request);
        assert.equal(result.status, "unreadable");
        assert.deepEqual(result.hosts, []);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect(
    "#444/AC-8 reads a config that is a link to a regular file, as dotfile managers make it",
    () =>
      withHome((home) =>
        Effect.gen(function* () {
          const real = NodePath.join(home, "real-config");
          NodeFS.writeFileSync(real, `Host box\n  HostName ${INSTANCE}\n  User ubuntu\n`);
          NodeFS.mkdirSync(NodePath.join(home, ".ssh"));
          NodeFS.symlinkSync(real, NodePath.join(home, ".ssh", "config"));
          const result = yield* importSshConfig(environmentIn(home), true, request);
          assert.equal(result.status, "ok");
          assert.equal(result.hosts.length, 1);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect("#444/AC-8 reads nothing while Labs is off", () =>
    withHome((home) =>
      Effect.gen(function* () {
        writeConfig(home, `Host box\n  HostName ${INSTANCE}\n  User ubuntu\n`);
        const result = yield* importSshConfig(environmentIn(home), false, request);
        assert.deepEqual(result, {
          status: "disabled",
          hosts: [],
          issues: [],
          skipped: 0,
          proxyCommand: null,
        });
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect(
    "#444/AC-8 offers no ProxyCommand when the launcher path holds a file the app did not write",
    () =>
      withHome((home) =>
        Effect.gen(function* () {
          writeConfig(home, `Host box\n  HostName ${INSTANCE}\n  User ubuntu\n`);
          const bin = NodePath.join(home, ".ahrena-code", "bin");
          NodeFS.mkdirSync(bin, { recursive: true });
          NodeFS.writeFileSync(NodePath.join(bin, "ahrena-ssm-proxy"), "#!/bin/sh\necho other\n");
          const result = yield* importSshConfig(environmentIn(home), true, request);
          assert.equal(result.status, "ok");
          assert.equal(result.hosts.length, 1);
          assert.isNull(result.proxyCommand);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect("#444/AC-8 offers no ProxyCommand where no launcher is installed", () =>
    withHome((home) =>
      Effect.gen(function* () {
        writeConfig(home, `Host box\n  HostName ${INSTANCE}\n  User ubuntu\n`);
        const result = yield* importSshConfig(
          environmentIn(home, { platform: "win32" }),
          true,
          request,
        );
        assert.equal(result.status, "ok");
        assert.isNull(result.proxyCommand);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );
});
