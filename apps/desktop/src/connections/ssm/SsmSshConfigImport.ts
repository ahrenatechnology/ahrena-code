import type { DesktopSsmSshConfigImport, DesktopSsmSshConfigRequest } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { installProxyLauncher, proxyCommandOf } from "./proxy/SsmProxyLauncher.ts";
import { parseSshConfig } from "./SsmSshConfig.ts";
import { readSshConfigTree } from "./SsmSshConfigTree.ts";

const none = (status: DesktopSsmSshConfigImport["status"]): DesktopSsmSshConfigImport => ({
  status,
  hosts: [],
  issues: [],
  skipped: 0,
  proxyCommand: null,
});

/**
 * The read-only import of `~/.ssh/config`: the `Host` entries that name a managed instance, as
 * configs ready to save, and the one `ProxyCommand` line that makes `ssh` use this app. It
 * never writes the file.
 */
export const importSshConfig = Effect.fn("importSshConfig")(function* (
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
  enabled: boolean,
  request: DesktopSsmSshConfigRequest,
) {
  if (!enabled) return none("disabled");
  const tree = yield* readSshConfigTree(environment.homeDirectory);
  if (tree.status !== "ok") return none(tree.status);
  const parsed = parseSshConfig(tree.text, { ...request, home: environment.homeDirectory });
  const launcher = yield* installProxyLauncher(environment);
  return {
    status: "ok",
    hosts: parsed.hosts,
    issues: parsed.issues,
    skipped: parsed.skipped,
    proxyCommand: Option.isSome(launcher)
      ? `ProxyCommand ${proxyCommandOf(launcher.value, request.sessionId, request.region)}`
      : null,
  } satisfies DesktopSsmSshConfigImport;
});
