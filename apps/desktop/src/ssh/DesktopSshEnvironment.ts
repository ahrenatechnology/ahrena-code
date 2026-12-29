import type {
  DesktopAwsState,
  DesktopDiscoveredSshHost,
  DesktopRemoteUpdateFailed,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
  DesktopSshEnvironmentEnsureOptions,
} from "@t3tools/contracts";
import { CLI_RELEASE_BASE_URL_ENV } from "@t3tools/shared/cliRelease";
import * as NetService from "@t3tools/shared/Net";
import * as SshAuth from "@t3tools/ssh/auth";
import { resolveSshTarget, targetConnectionKey } from "@t3tools/ssh/command";
import { discoverSshHosts } from "@t3tools/ssh/config";
import {
  SshCommandError,
  SshHostDiscoveryError,
  SshInvalidTargetError,
  SshLaunchError,
  SshPairingError,
  SshPasswordPromptError,
  SshReadinessError,
} from "@t3tools/ssh/errors";
import * as SshTunnel from "@t3tools/ssh/tunnel";
import * as Context from "effect/Context";
import type * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Option from "effect/Option";
import serverPackageJson from "../../../server/package.json" with { type: "json" };

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { DesktopAwsCloud } from "../cloud/DesktopAwsCloud.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";

import * as DesktopSshPasswordPrompts from "./DesktopSshPasswordPrompts.ts";
import * as DesktopSshSsmSignIn from "./DesktopSshSsmSignIn.ts";

export type DesktopSshEnvironmentRuntimeServices =
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
  | NetService.NetService;

export type DesktopSshEnvironmentOperationError =
  | SshCommandError
  | SshInvalidTargetError
  | SshLaunchError
  | SshPairingError
  | SshReadinessError
  | SshPasswordPromptError
  | DesktopSshSsmSignIn.DesktopSshAwsSessionExpiredError
  | NetService.NetError;

export type DesktopSshEnvironmentDiscoverError = SshHostDiscoveryError;

export class DesktopSshEnvironment extends Context.Service<
  DesktopSshEnvironment,
  {
    readonly discoverHosts: (input?: {
      readonly homeDir?: string;
    }) => Effect.Effect<readonly DesktopDiscoveredSshHost[], DesktopSshEnvironmentDiscoverError>;
    readonly resolveHost: (
      alias: string,
    ) => Effect.Effect<DesktopSshEnvironmentTarget, SshCommandError | SshInvalidTargetError>;
    readonly ensureEnvironment: (
      target: DesktopSshEnvironmentTarget,
      options?: DesktopSshEnvironmentEnsureOptions,
    ) => Effect.Effect<DesktopSshEnvironmentBootstrap, DesktopSshEnvironmentOperationError>;
    /** The latest failed update of the environment, until it connects on the version it was moved to. */
    readonly remoteUpdateFailure: (
      target: DesktopSshEnvironmentTarget,
    ) => Effect.Effect<DesktopRemoteUpdateFailed | null>;
    readonly finishTunnelClaim: (claim: string, retain: boolean) => Effect.Effect<void>;
    readonly disconnectEnvironment: (
      target: DesktopSshEnvironmentTarget,
    ) => Effect.Effect<void, DesktopSshEnvironmentOperationError>;
    readonly closeAllTunnels: Effect.Effect<void>;
  }
>()("@t3tools/desktop/ssh/DesktopSshEnvironment") {}

export interface DesktopSshEnvironmentLayerOptions {
  readonly resolveCliRunner?: Effect.Effect<SshTunnel.RemoteT3RunnerOptions>;
  readonly resolveLauncherId?: Effect.Effect<string | null>;
}

export const resolveDesktopSshCliRunner = (
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
  env: NodeJS.ProcessEnv,
): SshTunnel.RemoteT3RunnerOptions => {
  const devRemoteEntryPath = Option.getOrUndefined(environment.devRemoteT3ServerEntryPath);
  if (environment.isDevelopment && devRemoteEntryPath !== undefined) {
    return {
      nodeScriptPath: devRemoteEntryPath,
      nodeEngineRange: serverPackageJson.engines.node,
    };
  }
  const releaseBaseUrl = env[CLI_RELEASE_BASE_URL_ENV]?.trim() || undefined;
  return {
    archiveVersion: environment.appVersion,
    ...(releaseBaseUrl === undefined ? {} : { releaseBaseUrl }),
  };
};

// Remote servers record this ID as their owner, so it has to outlive restarts,
// updates and edits to a saved connection. Without a stored one there is none.
export const readOrCreateLauncherId = Effect.fn("desktop.ssh.readOrCreateLauncherId")(
  function* (filePath: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const random = yield* SecureRandom.SecureRandom;
    // Any other read failure may hide a stored ID, which a new one would overwrite.
    const stored = yield* fileSystem.readFileString(filePath).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound",
        () => Effect.succeed(""),
      ),
    );
    if (/^[0-9a-f]{32}$/u.test(stored.trim())) return stored.trim();
    const launcherId = (yield* random.uuidV4()).replace(/-/g, "");
    yield* fileSystem.writeFileString(filePath, `${launcherId}\n`);
    return launcherId;
  },
  Effect.orElseSucceed(() => null),
);

function discoverDesktopSshHostsEffect(input?: { readonly homeDir?: string }) {
  return discoverSshHosts(input ?? {});
}

const isSshPasswordPromptError = Schema.is(SshPasswordPromptError);
const isSshLaunchError = Schema.is(SshLaunchError);

export function isDesktopSshPasswordPromptCancellation(
  error: unknown,
): error is SshPasswordPromptError {
  return (
    isSshPasswordPromptError(error) &&
    DesktopSshPasswordPrompts.isDesktopSshPasswordPromptCancellation(error.cause)
  );
}

function unexpectedPasswordPromptError(error: never): never {
  throw new Error(`Unhandled desktop SSH password prompt error: ${String(error)}`);
}

function toSshPasswordPromptError(
  cause: DesktopSshPasswordPrompts.DesktopSshPasswordPromptRequestError,
): SshPasswordPromptError {
  let message: string;
  switch (cause._tag) {
    case "DesktopSshPromptRequestIdGenerationError":
      message = "Secure randomness is unavailable.";
      break;
    case "DesktopSshPromptWindowUnavailableError":
    case "DesktopSshPromptPresentationError":
      message = "Ahrena Code window is not available for SSH authentication.";
      break;
    case "DesktopSshPromptTimedOutError":
      message = `SSH authentication timed out for ${cause.destination}.`;
      break;
    case "DesktopSshPromptCancelledError":
      message = `SSH authentication cancelled for ${cause.destination}.`;
      break;
    case "DesktopSshPromptWindowClosedError":
      message = "SSH authentication was cancelled because the app window closed.";
      break;
    case "DesktopSshPromptServiceStoppedError":
      message = "SSH password prompt service stopped.";
      break;
    default:
      return unexpectedPasswordPromptError(cause);
  }
  return new SshPasswordPromptError({ message, cause });
}

const makePasswordPrompt = (
  prompts: DesktopSshPasswordPrompts.DesktopSshPasswordPrompts["Service"],
): SshAuth.SshPasswordPrompt["Service"] => ({
  isAvailable: true,
  request: (request: SshAuth.SshPasswordRequest) =>
    prompts.request(request).pipe(Effect.mapError(toSshPasswordPromptError)),
});

/** @public */
export const make = Effect.gen(function* () {
  const manager = yield* SshTunnel.SshEnvironmentManager;
  const prompts = yield* DesktopSshPasswordPrompts.DesktopSshPasswordPrompts;
  const runtimeContext = yield* Effect.context<DesktopSshEnvironmentRuntimeServices>();
  const passwordPrompt = SshAuth.SshPasswordPrompt.of(makePasswordPrompt(prompts));
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const cloud = yield* DesktopAwsCloud;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const awsStates = yield* PubSub.unbounded<DesktopAwsState>();
  yield* cloud.subscribe((state) => PubSub.publish(awsStates, state).pipe(Effect.asVoid));
  const ensureSsmSignIn = DesktopSshSsmSignIn.makeEnsureSsmSignIn({
    home: environment.homeDirectory,
    cloud,
    states: awsStates,
    dialog,
  });
  const remoteUpdateFailures = new Map<string, DesktopRemoteUpdateFailed>();
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  yield* powerMonitor.onSimpleEvent("resume", () => {
    runSync(manager.markTunnelsUnverified);
  });

  return DesktopSshEnvironment.of({
    discoverHosts: Effect.fn("desktop.ssh.discoverHosts")(function* (input) {
      return yield* discoverDesktopSshHostsEffect(input);
    }, Effect.provide(runtimeContext)),
    resolveHost: Effect.fn("desktop.ssh.resolveHost")(function* (alias) {
      return yield* resolveSshTarget(alias.trim());
    }, Effect.provide(runtimeContext)),
    ensureEnvironment: Effect.fn("desktop.ssh.ensureEnvironment")(
      function* (target, ensureOptions) {
        yield* ensureSsmSignIn(target);
        const key = targetConnectionKey(target);
        return yield* manager.ensureEnvironment(target, ensureOptions).pipe(
          Effect.tap((bootstrap) =>
            Effect.sync(() => {
              if (bootstrap.remoteUpdate === undefined) remoteUpdateFailures.delete(key);
              else remoteUpdateFailures.set(key, bootstrap.remoteUpdate);
            }),
          ),
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (isSshLaunchError(error) && error.remoteUpdate !== undefined) {
                remoteUpdateFailures.set(key, error.remoteUpdate);
              }
            }),
          ),
        );
      },
      Effect.provideService(SshAuth.SshPasswordPrompt, passwordPrompt),
      Effect.provide(runtimeContext),
    ),
    remoteUpdateFailure: Effect.fn("desktop.ssh.remoteUpdateFailure")((target) =>
      Effect.sync(() => remoteUpdateFailures.get(targetConnectionKey(target)) ?? null),
    ),
    finishTunnelClaim: manager.finishTunnelClaim,
    disconnectEnvironment: Effect.fn("desktop.ssh.disconnectEnvironment")(
      function* (target) {
        return yield* manager.disconnectEnvironment(target);
      },
      Effect.provideService(SshAuth.SshPasswordPrompt, passwordPrompt),
      Effect.provide(runtimeContext),
    ),
    closeAllTunnels: manager.closeAllTunnels,
  });
});

export const layer = (
  options: DesktopSshEnvironmentLayerOptions = {},
): Layer.Layer<
  DesktopSshEnvironment,
  never,
  | DesktopEnvironment.DesktopEnvironment
  | DesktopAwsCloud
  | ElectronDialog.ElectronDialog
  | ElectronPowerMonitor.ElectronPowerMonitor
  | DesktopSshPasswordPrompts.DesktopSshPasswordPrompts
  | DesktopSshEnvironmentRuntimeServices
> =>
  Layer.effect(DesktopSshEnvironment, make).pipe(
    Layer.provide(
      SshTunnel.SshEnvironmentManager.layer({
        ...(options.resolveCliRunner === undefined
          ? {}
          : { resolveCliRunner: options.resolveCliRunner }),
        ...(options.resolveLauncherId === undefined
          ? {}
          : { resolveLauncherId: options.resolveLauncherId }),
      }),
    ),
  );
