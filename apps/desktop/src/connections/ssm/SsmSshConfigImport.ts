import type { DesktopSsmSshConfigImport, DesktopSsmSshConfigRequest } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import type * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { installProxyLauncher, proxyCommandOf } from "./proxy/SsmProxyLauncher.ts";
import { parseSshConfig } from "./SsmSshConfig.ts";

/** An ssh config is a few kilobytes; a file past this is not one. */
const MAX_BYTES = 1_000_000;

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
  const fs = yield* FileSystem.FileSystem;
  const file = environment.path.join(environment.homeDirectory, ".ssh", "config");
  const info = yield* fs.stat(file).pipe(Effect.result);
  if (Result.isFailure(info)) {
    return none(info.failure.reason._tag === "NotFound" ? "missing" : "unreadable");
  }
  if (info.success.type !== "File" || Number(info.success.size) > MAX_BYTES) {
    return none("unreadable");
  }
  const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  if (text === null) return none("unreadable");
  const parsed = parseSshConfig(text, { ...request, home: environment.homeDirectory });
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
