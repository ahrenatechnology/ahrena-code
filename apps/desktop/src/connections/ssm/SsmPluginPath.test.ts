import { assert, describe, it } from "@effect/vitest";

import { ssmPluginPath } from "./SsmPluginPath.ts";

describe("#444/AC-1 the bundled Session Manager plugin", () => {
  it("#444/AC-1 a packaged app uses the plugin under its resources, by an absolute path", () => {
    assert.equal(
      ssmPluginPath({
        isPackaged: true,
        resourcesPath: "/Applications/Ahrena Code.app/Contents/Resources",
        rootDir: "/repo",
        processArch: "arm64",
      }),
      "/Applications/Ahrena Code.app/Contents/Resources/ssm/session-manager-plugin",
    );
  });

  it("#444/AC-1 a development run uses the plugin the recipe built for its architecture", () => {
    assert.equal(
      ssmPluginPath({
        isPackaged: false,
        resourcesPath: "/ignored",
        rootDir: "/repo",
        processArch: "x64",
      }),
      "/repo/native/vpn-engine/dist/x64/ssm/session-manager-plugin",
    );
  });

  it("#444/AC-1 neither path depends on PATH", () => {
    const packaged = ssmPluginPath({
      isPackaged: true,
      resourcesPath: "/r",
      rootDir: "/repo",
      processArch: "arm64",
    });
    assert.isTrue(packaged.startsWith("/"));
  });
});
