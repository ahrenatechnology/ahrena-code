// oxlint-disable effecttsgo/node-builtin-import -- fake CLIs are real files that real processes run.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOT = NodePath.join(import.meta.dirname, "../../node_modules/.cache/test-executables");

/** Parent directory for temporary files a test has to execute. */
export function executableTempRoot(): string {
  NodeFS.mkdirSync(ROOT, { recursive: true });
  return ROOT;
}
