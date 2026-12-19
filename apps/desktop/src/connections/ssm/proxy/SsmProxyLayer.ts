import * as NodeOS from "node:os"; // @effect-diagnostics nodeBuiltinImport:off - names the per-user socket directory when the app's own path is too long
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "../../../app/DesktopEnvironment.ts";
import { DesktopSsm } from "../DesktopSsm.ts";
import { serveSsmProxyAgent } from "./SsmProxyAgent.ts";
import { installProxyLauncher } from "./SsmProxyLauncher.ts";
import { socketLocation } from "./SsmProxySocket.ts";

/**
 * Installs the `ssm-proxy` launcher and serves its socket for as long as the app runs. A socket that cannot be
 * served is logged and never stops the app: the tunnels that need no proxy keep working.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const ssm = yield* DesktopSsm;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    yield* installProxyLauncher(environment);
    const uid = process.getuid?.();
    if (uid === undefined || environment.platform === "win32") return;
    const place = socketLocation({ baseDir: environment.baseDir, uid, tmpRoot: NodeOS.tmpdir() });
    const serving = yield* serveSsmProxyAgent({ ...place, uid, grant: ssm.grant });
    if (!serving) yield* Effect.logWarning("the ssm-proxy socket is not being served");
  }),
);
