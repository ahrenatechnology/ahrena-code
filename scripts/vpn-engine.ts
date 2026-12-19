#!/usr/bin/env node
/** Fetches the pinned VPN engine sources and fails when a checksum differs; native/vpn-engine/build.sh calls it. */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { Command, Flag } from "effect/cli";

import { VpnEngineArch, fetchVpnEngineSources } from "./lib/vpn-engine.ts";

export const makeVpnEngineCommand = (fetchSources: typeof fetchVpnEngineSources) =>
  Command.make("vpn-engine").pipe(
    Command.withSubcommands([
      Command.make(
        "fetch",
        {
          arch: Flag.Literals("arch", VpnEngineArch.literals),
          directory: Flag.String("dir"),
        },
        ({ arch, directory }) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const repoRoot = path.resolve(import.meta.dirname, "..");
            yield* fetchSources({ repoRoot, arch, directory: path.resolve(directory) });
          }),
      ),
    ]),
  );

export const vpnEngineCommand = makeVpnEngineCommand(fetchVpnEngineSources);

if (import.meta.main) {
  Command.run(vpnEngineCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
