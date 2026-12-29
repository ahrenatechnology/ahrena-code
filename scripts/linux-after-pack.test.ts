// oxlint-disable effecttsgo/node-builtin-import -- Applies real file modes in a temporary app folder.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { createLegacyExecutableAlias, removeSharedWriteAccess } from "./linux-after-pack.ts";

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("removeSharedWriteAccess", () => {
  it("removes group and other write access from the packed app only", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-after-pack-"));
    try {
      const appOutDir = NodePath.join(root, "app");
      const modes = {
        "app/t3code": [0o777, 0o755],
        "app/resources.pak": [0o666, 0o644],
        "app/chrome-sandbox": [0o4777, 0o4755],
        "app/resources/app.asar": [0o644, 0o644],
        "outside/file": [0o666, 0o666],
      } as const;
      await NodeFSP.mkdir(NodePath.join(appOutDir, "resources"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(root, "outside"));
      for (const [file, [before]] of Object.entries(modes)) {
        await NodeFSP.writeFile(NodePath.join(root, file), "");
        await NodeFSP.chmod(NodePath.join(root, file), before);
      }
      await NodeFSP.chmod(NodePath.join(appOutDir, "resources"), 0o777);
      await NodeFSP.symlink("../outside", NodePath.join(appOutDir, "linked-dir"));

      await removeSharedWriteAccess(appOutDir);

      for (const [file, [, after]] of Object.entries(modes)) {
        const { mode } = await NodeFSP.stat(NodePath.join(root, file));
        expect([file, mode & 0o7777]).toEqual([file, after]);
      }
      const { mode: resourcesMode } = await NodeFSP.stat(NodePath.join(appOutDir, "resources"));
      expect(resourcesMode & 0o7777).toBe(0o755);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("legacy executable alias", () => {
  it("resolves the canonical executable and refuses to overwrite another file", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ahrena-alias-"));
    try {
      await NodeFSP.writeFile(NodePath.join(root, "ahrena-code"), "canonical");
      await createLegacyExecutableAlias(root, "ahrena-code");
      await createLegacyExecutableAlias(root, "ahrena-code");
      expect(await NodeFSP.readlink(NodePath.join(root, "t3code"))).toBe("ahrena-code");
      expect(await NodeFSP.readFile(NodePath.join(root, "t3code"), "utf8")).toBe("canonical");
      await NodeFSP.unlink(NodePath.join(root, "t3code"));
      await NodeFSP.symlink("elsewhere", NodePath.join(root, "t3code"));
      await expect(createLegacyExecutableAlias(root, "ahrena-code")).rejects.toMatchObject({
        code: "EEXIST",
      });
      expect(await NodeFSP.readlink(NodePath.join(root, "t3code"))).toBe("elsewhere");
      await NodeFSP.unlink(NodePath.join(root, "t3code"));
      await NodeFSP.writeFile(NodePath.join(root, "t3code"), "existing");
      await expect(createLegacyExecutableAlias(root, "ahrena-code")).rejects.toMatchObject({
        code: "EEXIST",
      });
      expect(await NodeFSP.readFile(NodePath.join(root, "t3code"), "utf8")).toBe("existing");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("gives a Dev build no release alias (#1066/AC-1)", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ahrena-alias-"));
    try {
      await NodeFSP.writeFile(NodePath.join(root, "ahrena-code-dev"), "dev");
      await createLegacyExecutableAlias(root, "ahrena-code-dev");
      expect(await NodeFSP.readdir(root)).toEqual(["ahrena-code-dev"]);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});
