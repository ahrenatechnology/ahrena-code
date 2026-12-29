// oxlint-disable effecttsgo/node-builtin-import -- electron-builder afterPack hook: a plain async function with no Effect runtime
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { scanGlibcNeeds } from "./linux-glibc.ts";

const prepareServerCompileCache: (context: AfterPackContext) => Promise<void> =
  NodeModule.createRequire(import.meta.url)("./prepare-server-compile-cache.cjs");

interface AfterPackContext {
  readonly appOutDir: string;
  readonly packager: { readonly executableName: string };
  readonly electronPlatformName: string;
  readonly targets: ReadonlyArray<{
    readonly name: string;
    readonly options?: { depends?: string | string[] } | null;
  }>;
}

// Electron's Linux zips can ship world-writable files (44.10.0 has 0777 binaries), and
// electron-builder copies zip modes verbatim into the .deb and AppImage.
export default async function afterPack(context: AfterPackContext): Promise<void> {
  await createLegacyExecutableAlias(context.appOutDir, context.packager.executableName);
  await prepareServerCompileCache(context);
  await removeSharedWriteAccess(context.appOutDir);
  const { minimum } = await scanGlibcNeeds(context.appOutDir);
  for (const target of context.targets) {
    if (target.name !== "deb") continue;
    if (!target.options || !Array.isArray(target.options.depends)) {
      throw new Error("Linux deb target must configure its dependencies before afterPack");
    }
    // FPM snapshots config when targets are created; update the target's resolved options.
    // Targets are shared across arches, so replace any entry an earlier arch added.
    target.options.depends = [
      ...target.options.depends.filter((dependency) => !dependency.startsWith("libc6 ")),
      `libc6 (>= ${minimum})`,
    ];
  }
}

// Walks by hand: recursive readdir follows directory symlinks out of the app folder.
export async function removeSharedWriteAccess(path: string): Promise<void> {
  const stats = await NodeFSP.lstat(path);
  if (stats.isSymbolicLink()) return;
  if (stats.mode & 0o022) await NodeFSP.chmod(path, stats.mode & 0o7755);
  if (!stats.isDirectory()) return;
  for (const entry of await NodeFSP.readdir(path)) {
    await removeSharedWriteAccess(NodePath.join(path, entry));
  }
}

// Old desktop launchers may still resolve this basename inside an updated bundle; a Dev build has none.
// Never replace an existing file: a conflicting artifact must fail packaging.
export async function createLegacyExecutableAlias(
  appOutDir: string,
  executableName: string,
): Promise<void> {
  if (executableName !== "ahrena-code") return;
  await NodeFSP.access(NodePath.join(appOutDir, "ahrena-code"));
  const aliasPath = NodePath.join(appOutDir, "t3code");
  try {
    await NodeFSP.symlink("ahrena-code", aliasPath);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === "EEXIST" &&
      (await NodeFSP.lstat(aliasPath)).isSymbolicLink() &&
      (await NodeFSP.readlink(aliasPath)) === "ahrena-code"
    )
      return;
    throw error;
  }
}
