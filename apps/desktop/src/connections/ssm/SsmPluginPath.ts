// oxlint-disable-next-line effecttsgo/node-builtin-import -- pure path joining of a bundled binary
import * as NodePath from "node:path";

export interface SsmPluginLocation {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly rootDir: string;
  readonly processArch: string;
}

/**
 * Where the bundled `session-manager-plugin` lives. It is an absolute path, so a tunnel opens with
 * no `aws` or `session-manager-plugin` on `PATH`.
 */
export function ssmPluginPath(location: SsmPluginLocation): string {
  if (location.isPackaged) {
    return NodePath.join(location.resourcesPath, "ssm", "session-manager-plugin");
  }
  return NodePath.join(
    location.rootDir,
    "native",
    "vpn-engine",
    "dist",
    location.processArch,
    "ssm",
    "session-manager-plugin",
  );
}
