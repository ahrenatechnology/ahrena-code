import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { makeMuseAdapter } from "../../packages/provider-muse/src/server/adapter.ts";
import { checkMuseProviderStatus } from "../../packages/provider-muse/src/server/status.ts";
import { MuseSettings } from "../../packages/provider-muse/src/settings.ts";
import { makeOpenCodeAdapter } from "../../packages/provider-opencode/src/server/adapter.ts";
import * as OpenCodeRuntime from "../../packages/provider-opencode/src/server/OpenCodeRuntime.ts";
import * as OpenCodeServerLedger from "../../packages/provider-opencode/src/server/OpenCodeServerLedger.ts";
import * as OpenCode2Adapter from "../../packages/provider-opencode/src/server/v2/adapter.ts";
import * as OpenCode2Client from "../../packages/provider-opencode/src/server/v2/OpenCode2Client.ts";
import * as OpenCode2Server from "../../packages/provider-opencode/src/server/v2/OpenCode2Server.ts";
import { probeOpenCodeBinary } from "../../packages/provider-opencode/src/server/versionProbe.ts";
import { OpenCodeSettings } from "../../packages/provider-opencode/src/settings.ts";
import * as AdapterHarness from "../../packages/provider-testing/src/adapterHarness.ts";
import type { Provider } from "./grade.ts";

const TURN_TIMEOUT = "5 minutes";
const decodeOpenCodeSettings = Schema.decodeSync(OpenCodeSettings);
const decodeMuseSettings = Schema.decodeSync(MuseSettings);

export class RoleChannelTurnError extends Schema.TaggedError<RoleChannelTurnError>()(
  "RoleChannelTurnError",
  { reason: Schema.String },
) {}

export interface RoleChannelTurn {
  readonly key: string;
  readonly model: string;
  readonly message: string;
  /** The selected agent's role, handed to the adapter exactly as the session manager hands it. */
  readonly frameworkInstructions: string | undefined;
}

export type OpenedProvider =
  | {
      readonly kind: "ready";
      readonly ask: (turn: RoleChannelTurn) => Effect.Effect<string, unknown>;
    }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface OpenProviderInput {
  readonly provider: Provider;
  readonly binaryPath: string;
  readonly cwd: string;
}

const instanceIdOf = (provider: Provider) =>
  ProviderInstanceId.make(provider === "muse" ? "muse" : "opencode");

// Each turn runs on a thread of its own, so no role or reply carries over between samples.
const askThrough = (
  adapter: ProviderAdapter.ProviderAdapter["Service"],
  provider: Provider,
  cwd: string,
) =>
  Effect.fn("roleChannel.ask")(
    function* (turn: RoleChannelTurn) {
      const harness = yield* AdapterHarness.open(adapter, {
        threadId: ThreadId.make(`thread:role-channel:${provider}:${turn.key}`),
        providerSessionId: ProviderSessionId.make(`session:role-channel:${provider}:${turn.key}`),
        modelSelection: { instanceId: instanceIdOf(provider), model: turn.model },
        cwd,
        runtimeMode: "full-access",
      });
      const thread = yield* harness.ensureThread();
      const { turn: handle, terminal } = yield* thread
        .turn(
          turn.message,
          turn.frameworkInstructions === undefined
            ? {}
            : { frameworkInstructions: turn.frameworkInstructions },
        )
        .pipe(
          Effect.timeoutOrElse({
            duration: TURN_TIMEOUT,
            orElse: () =>
              Effect.fail(new RoleChannelTurnError({ reason: `no reply in ${TURN_TIMEOUT}` })),
          }),
        );
      if (terminal.status === "failed")
        return yield* new RoleChannelTurnError({
          reason: `turn failed: ${terminal.failure.class}${terminal.failure.code === null ? "" : ` (${terminal.failure.code})`}`,
        });
      return harness.assistantText(handle);
    },
    Effect.scoped,
    Effect.provide(AdapterHarness.testLayer({ cwd, runBackgroundWork: false })),
  );

const openCodeLayer = (cwd: string) =>
  Layer.mergeAll(
    OpenCode2Client.layer,
    OpenCodeRuntime.layer.pipe(Layer.provide(OpenCodeServerLedger.layer({ stateDir: cwd }))),
  ).pipe(Layer.provideMerge(FetchHttpClient.layer));

const openOpenCode = Effect.fn("roleChannel.openOpenCode")(function* (
  input: OpenProviderInput & { readonly provider: "opencode-v1" | "opencode-v2" },
) {
  const wanted = input.provider === "opencode-v1" ? "v1" : "v2";
  const probed = yield* probeOpenCodeBinary(input.binaryPath, process.env).pipe(Effect.result);
  if (probed._tag === "Failure")
    return {
      kind: "unavailable",
      reason: `${input.binaryPath}: ${probed.failure.detail}`,
    } satisfies OpenedProvider;
  if (probed.success.generation !== wanted)
    return {
      kind: "unavailable",
      reason: `${input.binaryPath} is OpenCode ${probed.success.version}; ${input.provider} needs ${wanted === "v1" ? "1.x" : "2.x"}`,
    } satisfies OpenedProvider;
  const instanceId = instanceIdOf(input.provider);
  const adapter =
    input.provider === "opencode-v1"
      ? yield* makeOpenCodeAdapter({
          instanceId,
          settings: decodeOpenCodeSettings({
            enabled: true,
            binaryPath: input.binaryPath,
          }),
          environment: process.env,
        })
      : yield* OpenCode2Adapter.make(instanceId).pipe(
          Effect.provideServiceEffect(
            OpenCode2Server.OpenCode2Server,
            OpenCode2Server.make({
              binaryPath: input.binaryPath,
              serverUrl: "",
              serverPassword: "",
              directory: input.cwd,
              environment: process.env,
            }),
          ),
        );
  return {
    kind: "ready",
    ask: askThrough(adapter, input.provider, input.cwd),
  } satisfies OpenedProvider;
});

const openMuse = Effect.fn("roleChannel.openMuse")(function* (input: OpenProviderInput) {
  const settings = decodeMuseSettings({ enabled: true, binaryPath: input.binaryPath });
  const status = yield* checkMuseProviderStatus(settings, process.env, input.cwd);
  if (status.status !== "ready")
    return {
      kind: "unavailable",
      reason: status.message ?? `Muse Code status is ${status.status}`,
    } satisfies OpenedProvider;
  const adapter = yield* makeMuseAdapter({
    instanceId: instanceIdOf("muse"),
    settings,
    environment: process.env,
  });
  return { kind: "ready", ask: askThrough(adapter, "muse", input.cwd) } satisfies OpenedProvider;
});

/** Starts nothing a provider cannot run; a missing binary or login comes back as `unavailable`. */
export const openProvider = Effect.fn("roleChannel.openProvider")(function* (
  input: OpenProviderInput,
) {
  const { provider } = input;
  const services = openCodeLayer(input.cwd).pipe(
    Layer.provideMerge(AdapterHarness.testLayer({ cwd: input.cwd, runBackgroundWork: false })),
  );
  return provider === "muse"
    ? yield* openMuse(input).pipe(Effect.provide(services))
    : yield* openOpenCode({ ...input, provider }).pipe(Effect.provide(services));
});
