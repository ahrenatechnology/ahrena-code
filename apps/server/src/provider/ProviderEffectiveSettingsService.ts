import {
  ClaudeSettings,
  CodexSettings,
  ProviderSettingsInstanceNotFoundError,
  type ProviderEffectiveSettings,
  type ProviderInstanceId,
  type ProviderSettingsFileFailure,
  type ServerSettingsFailure,
} from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseToml } from "smol-toml";

import { ServerSettingsService } from "../serverSettings.ts";
import { resolveClaudeHomePath } from "./Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "./Drivers/CodexHomeLayout.ts";
import {
  resolveProviderEffectiveSettings,
  type ProviderSettingsFileState,
} from "./ProviderEffectiveSettings.ts";
import { deriveProviderInstanceConfigMap } from "./ProviderInstanceRegistryHydration.ts";

export class ProviderEffectiveSettingsService extends Context.Service<
  ProviderEffectiveSettingsService,
  {
    /** The instance's effective settings on this environment's host. It only reads. */
    readonly read: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly canEdit: boolean;
    }) => Effect.Effect<
      ProviderEffectiveSettings,
      ProviderSettingsInstanceNotFoundError | ServerSettingsFailure
    >;
  }
>()("ahrena-code/provider/ProviderEffectiveSettingsService") {}

interface SettingsFile {
  readonly path: string;
  readonly parse: (text: string) => unknown;
}

// An absent stored config is the driver's defaults; one that does not decode is an instance the
// registry marks unavailable and never launches, so it has no settings file.
const decodeStored = <S extends Schema.Decoder<unknown>>(schema: S, stored: unknown) => {
  const decode = Schema.decodeUnknownOption(schema);
  return decode(stored ?? {});
};

const failureReason = (cause: {
  readonly reason: { readonly _tag: string };
}): ProviderSettingsFileFailure =>
  cause.reason._tag === "PermissionDenied" ? "permissionDenied" : "unavailable";

export const layer = Layer.effect(
  ProviderEffectiveSettingsService,
  Effect.gen(function* () {
    const settingsService = yield* ServerSettingsService;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const displayPath = (filePath: string, home: string) =>
      filePath === home || filePath.startsWith(`${home}${path.sep}`)
        ? `~${filePath.slice(home.length)}`
        : filePath;

    const readFile = (file: SettingsFile, home: string): Effect.Effect<ProviderSettingsFileState> =>
      fileSystem.readFileString(file.path).pipe(
        Effect.map((text): ProviderSettingsFileState => {
          try {
            return { status: "read", content: file.parse(text) };
          } catch {
            return { status: "unreadable", reason: "invalidContent" };
          }
        }),
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (cause.reason._tag === "NotFound") return { status: "missing" } as const;
            if (cause.reason._tag !== "PermissionDenied") {
              yield* Effect.logWarning("Provider settings file unavailable", {
                path: displayPath(file.path, home),
                reason: cause.reason._tag,
              });
            }
            return { status: "unreadable", reason: failureReason(cause) } as const;
          }),
        ),
      );

    // The directory the launched provider reads its user settings from: the same inputs its
    // driver and adapter use, in the same order.
    const settingsFileOf = Effect.fn("ProviderEffectiveSettingsService.settingsFileOf")(function* (
      driver: string,
      stored: unknown,
      environment: NodeJS.ProcessEnv,
    ): Effect.fn.Return<SettingsFile | undefined> {
      if (driver === "claudeAgent") {
        const decoded = decodeStored(ClaudeSettings, stored);
        if (Option.isNone(decoded)) return undefined;
        const config = decoded.value;
        const home = yield* resolveClaudeHomePath(config, environment).pipe(
          Effect.provideService(Path.Path, path),
        );
        return { path: path.join(home, "settings.json"), parse: (text) => JSON.parse(text) };
      }
      if (driver === "codex") {
        const decoded = decodeStored(CodexSettings, stored);
        if (Option.isNone(decoded)) return undefined;
        const config = decoded.value;
        // CodexDriver reads CODEX_HOME from the merged environment when no home path is set.
        const environmentHome = environment.CODEX_HOME;
        const layout = yield* resolveCodexHomeLayout(
          !config.homePath.trim() && environmentHome?.trim()
            ? { ...config, homePath: environmentHome }
            : config,
        ).pipe(Effect.provideService(Path.Path, path));
        // A shadow home is the CODEX_HOME the app-server runs with.
        const home = layout.effectiveHomePath ?? layout.sharedHomePath;
        return { path: path.join(home, "config.toml"), parse: (text) => parseToml(text) };
      }
      return undefined;
    });

    const read = Effect.fn("ProviderEffectiveSettingsService.read")(function* (input: {
      readonly instanceId: ProviderInstanceId;
      readonly canEdit: boolean;
    }) {
      const settings = yield* settingsService.getSettings;
      const instances = deriveProviderInstanceConfigMap(settings);
      const instance = Object.hasOwn(instances, input.instanceId)
        ? instances[input.instanceId]
        : undefined;
      if (instance === undefined) {
        return yield* new ProviderSettingsInstanceNotFoundError({ instanceId: input.instanceId });
      }

      const hostEnv = yield* HostProcess.Environment;
      const home = yield* HostProcess.HomeDirectory;
      const environment = yield* mergeProviderInstanceEnvironment(instance.environment, hostEnv);
      const located = yield* settingsFileOf(instance.driver, instance.config, environment);
      const state = located === undefined ? undefined : yield* readFile(located, home);

      return resolveProviderEffectiveSettings({
        driver: instance.driver,
        appConfig: instance.config,
        appIdleCompaction: settings,
        ...(located === undefined || state === undefined
          ? {}
          : { file: { path: displayPath(located.path, home), state } }),
        instanceEnvironment: instance.environment,
        hostEnv,
        canEdit: input.canEdit,
      });
    });

    return ProviderEffectiveSettingsService.of({ read });
  }),
);
