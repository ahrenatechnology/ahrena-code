// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

/** The child env with git unable to locate a repository from `scratch`. */
export const isolatedGitEnv = (
  env: Readonly<Record<string, string | undefined>>,
  scratch: string,
): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !entry[0].toUpperCase().startsWith("GIT_"),
    ),
  ),
  GIT_CEILING_DIRECTORIES: NodePath.dirname(scratch),
});
