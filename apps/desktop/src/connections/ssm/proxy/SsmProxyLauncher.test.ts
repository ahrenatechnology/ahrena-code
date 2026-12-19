// oxlint-disable effecttsgo/node-builtin-import -- the launcher is written to and read from a real directory
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as DesktopEnvironment from "../../../app/DesktopEnvironment.ts";
import {
  MARKER,
  installProxyLauncher,
  proxyCommandOf,
  proxyLauncherPath,
  renderProxyLauncher,
} from "./SsmProxyLauncher.ts";

describe("#444/AC-7 the ProxyCommand an ssh config holds", () => {
  it("#444/AC-7 names the launcher, the host and port ssh fills in, the session and the region", () => {
    assert.equal(
      proxyCommandOf("/Users/dev/.ahrena-code/bin/ahrena-ssm-proxy", "acme", "sa-east-1"),
      "'/Users/dev/.ahrena-code/bin/ahrena-ssm-proxy' '%h' '%p' acme sa-east-1",
    );
  });

  it("#444/AC-7 quotes a path with a space or a quote so the shell sees one word", () => {
    assert.equal(
      proxyCommandOf("/Users/o'neil/Ahrena Code/bin/p", "acme", "sa-east-1"),
      `'/Users/o'"'"'neil/Ahrena Code/bin/p' '%h' '%p' acme sa-east-1`,
    );
  });
});

describe("#444/AC-7 the launcher script", () => {
  const script = renderProxyLauncher({
    executable: "/Applications/Ahrena Code.app/Contents/MacOS/Ahrena Code",
    entry:
      "/Applications/Ahrena Code.app/Contents/Resources/app.asar/apps/desktop/dist-electron/SsmProxyMain.cjs",
    socketPath: "/Users/dev/.ahrena-code/run/ssm-proxy.sock",
    pluginPath: "/Applications/Ahrena Code.app/Contents/Resources/ssm/session-manager-plugin",
  });

  it("#444/AC-7 runs the bundled entry as Node with the socket and the plugin it must use", () => {
    assert.isTrue(script.startsWith("#!/bin/sh\n"));
    assert.include(script, MARKER);
    assert.include(script, "export ELECTRON_RUN_AS_NODE=1");
    assert.include(script, "export AHRENA_SSM_SOCKET='/Users/dev/.ahrena-code/run/ssm-proxy.sock'");
    assert.include(script, "ssm/session-manager-plugin'");
    assert.include(script, 'exec "$app"');
    assert.include(script, '"$@"');
  });

  it("#444/AC-7 says so and exits 127 when the app has moved", () => {
    assert.include(script, 'if [ ! -x "$app" ]; then');
    assert.include(script, "exit 127");
  });
});

const environmentIn = (
  baseDir: string,
  patch: Partial<Record<string, unknown>> = {},
): DesktopEnvironment.DesktopEnvironment["Service"] =>
  ({
    isPackaged: true,
    platform: "darwin",
    baseDir,
    dirname: "/App/Contents/Resources/app.asar/apps/desktop/dist-electron",
    resourcesPath: "/App/Contents/Resources",
    appImagePath: Option.none(),
    path: NodePath,
    ...patch,
  }) as unknown as DesktopEnvironment.DesktopEnvironment["Service"]; // The service has dozens of members and the installer reads only these.

describe("#444/AC-7 installing the launcher at a stable path", () => {
  const withBase = <A, E, R>(use: (base: string) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ssm-launch-"))),
      use,
      (base) => Effect.sync(() => NodeFS.rmSync(base, { recursive: true, force: true })),
    );

  it.effect("#444/AC-7 writes an executable launcher under bin/", () =>
    withBase((base) =>
      Effect.gen(function* () {
        const written = yield* installProxyLauncher(environmentIn(base));
        const expected = proxyLauncherPath(environmentIn(base));
        assert.deepEqual(written, Option.some(expected));
        assert.equal(NodeFS.statSync(expected).mode & 0o777, 0o755);
        assert.include(NodeFS.readFileSync(expected, "utf8"), MARKER);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("#444/AC-7 leaves a file it did not write alone", () =>
    withBase((base) =>
      Effect.gen(function* () {
        const target = proxyLauncherPath(environmentIn(base));
        NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
        NodeFS.writeFileSync(target, "#!/bin/sh\necho mine\n");
        assert.deepEqual(yield* installProxyLauncher(environmentIn(base)), Option.none());
        assert.equal(NodeFS.readFileSync(target, "utf8"), "#!/bin/sh\necho mine\n");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect(
    "#444/AC-7 installs nothing from a development run, on Windows, or from an AppImage",
    () =>
      withBase((base) =>
        Effect.gen(function* () {
          for (const patch of [
            { isPackaged: false },
            { platform: "win32" },
            { appImagePath: Option.some("/x.AppImage") },
          ]) {
            assert.deepEqual(
              yield* installProxyLauncher(environmentIn(base, patch)),
              Option.none(),
            );
          }
          assert.isFalse(NodeFS.existsSync(NodePath.join(base, "bin")));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
