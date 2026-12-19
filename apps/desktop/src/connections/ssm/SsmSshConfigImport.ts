import type { DesktopSsmSshConfigImport, DesktopSsmSshConfigRequest } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import {
  proxyCommandOf,
  proxyLauncherPath,
  proxyLauncherSupported,
} from "./proxy/SsmProxyLauncher.ts";
import { parseSshConfig } from "./SsmSshConfig.ts";

/** An ssh config is a few kilobytes; a file past this is not one. */
const MAX_BYTES = 1_000_000;

const none = (status: DesktopSsmSshConfigImport["status"]): DesktopSsmSshConfigImport => ({
  status,
  hosts: [],
  issues: [],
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
  const fs = yield* FileSystem.FileSystem;
  const file = environment.path.join(environment.homeDirectory, ".ssh", "config");
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return none("missing");
  const text = yield* fs.readFileString(file).pipe(
    Effect.map((content) => (content.length > MAX_BYTES ? null : content)),
    Effect.orElseSucceed(() => null),
  );
  if (text === null) return none("unreadable");
  const parsed = parseSshConfig(text, { ...request, home: environment.homeDirectory });
  return {
    status: "ok",
    hosts: parsed.hosts,
    issues: parsed.issues,
    proxyCommand: proxyLauncherSupported(environment)
      ? `ProxyCommand ${proxyCommandOf(proxyLauncherPath(environment), request.sessionId, request.region)}`
      : null,
  } satisfies DesktopSsmSshConfigImport;
});
