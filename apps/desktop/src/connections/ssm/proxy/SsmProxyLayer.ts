import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "../../../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../../../app/DesktopObservability.ts";
import { DesktopSsm } from "../DesktopSsm.ts";
import { serveSsmProxyAgent } from "./SsmProxyAgent.ts";
import { installProxyLauncher, proxySocketLocation } from "./SsmProxyLauncher.ts";

const { logWarning } = makeComponentLogger("desktop-ssm-proxy");

/**
 * Installs the `ssm-proxy` launcher and serves its socket for as long as the app runs. A socket that cannot be
 * served is logged and never stops the app: the tunnels that need no proxy keep working.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const ssm = yield* DesktopSsm;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    yield* installProxyLauncher(environment);
    const place = proxySocketLocation(environment);
    if (Option.isNone(place) || environment.platform === "win32") return;
    const uid = process.getuid?.() ?? 0;
    const serving = yield* serveSsmProxyAgent({ ...place.value, uid, grant: ssm.grant });
    if (serving !== "ok")
      yield* logWarning("the ssm-proxy socket is not being served", { reason: serving });
  }),
);
