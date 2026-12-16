import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderEffectiveSettings,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";

import {
  configWithAppValue,
  readFailureReason,
  type ReadOutcome,
} from "./ProviderEffectiveSettings.logic";
import { buildProviderInstanceUpdatePatch } from "./SettingsPanels.logic";
import { providerInstanceFieldsDropped } from "./ProviderSettingsPanel.logic";
import type { SaveRequest } from "./useProviderEffectiveSettings";

/** The only fields a failure leaves the app with: never the error's text, a value or a response. */
export interface FailureReport {
  readonly operation: "readProviderEffectiveSettings" | "saveProviderSetting";
  readonly rowId?: string;
  readonly errorTag?: string;
  readonly traceId?: string;
}

export type ReportFailure = (report: FailureReport) => void;

const reportToConsole: ReportFailure = (report) => {
  console.warn("Provider settings request failed.", report);
};

function field(error: unknown, key: string): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value: unknown = Reflect.get(error, key);
  return typeof value === "string" && value !== "" ? value : undefined;
}

function failureFields(error: unknown): Pick<FailureReport, "errorTag" | "traceId"> {
  const errorTag = field(error, "_tag") ?? field(error, "name");
  const traceId = field(error, "traceId");
  return {
    ...(errorTag === undefined ? {} : { errorTag }),
    ...(traceId === undefined ? {} : { traceId }),
  };
}

type ReadCommand = (input: {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly instanceId: ProviderInstanceId };
}) => Promise<AtomCommandResult<ProviderEffectiveSettings, unknown>>;

/**
 * Reads what `WS_METHODS.serverGetProviderEffectiveSettings` answers for the instance. A failure
 * becomes the closed reason the sheet draws; the error itself goes no further than its tag and trace id.
 */
export function providerEffectiveSettingsReader(
  environmentId: EnvironmentId,
  run: ReadCommand,
  report: ReportFailure = reportToConsole,
): (instanceId: ProviderInstanceId) => Promise<ReadOutcome> {
  return async (instanceId) => {
    const result = await run({ environmentId, input: { instanceId } });
    if (result._tag === "Success") return { _tag: "Read", settings: result.value };
    if (isAtomCommandInterrupted(result)) return { _tag: "Unreachable", reason: "failed" };
    const error = squashAtomCommandFailure(result);
    report({ operation: "readProviderEffectiveSettings", ...failureFields(error) });
    return { _tag: "Unreachable", reason: readFailureReason(error) };
  };
}

type PersistCommand = (
  mutation: ProviderInstanceMutation,
  patch?: ServerSettingsPatch,
) => Promise<AtomCommandResult<ServerSettings, unknown>>;

export interface ProviderEffectiveSettingsWriterPorts {
  readonly settings: Pick<ServerSettings, "providerInstances">;
  readonly persist: PersistCommand;
  readonly report?: ReportFailure;
}

/**
 * Saves through the upsert the editor uses, so the sheet and the editor's Execution section write
 * the same field. Resolves `true` only when the environment stored the value.
 */
export function providerEffectiveSettingsWriter(
  ports: ProviderEffectiveSettingsWriterPorts,
): (request: SaveRequest) => Promise<boolean> {
  const report = ports.report ?? reportToConsole;
  return async (request) => {
    const current = ports.settings.providerInstances?.[request.instanceId];
    const { config: _previous, ...rest }: ProviderInstanceConfig = current ?? {
      driver: ProviderDriverKind.make(request.driver),
    };
    const config = configWithAppValue(current?.config, request.rowId, request.value);
    const next: ProviderInstanceConfig = config === undefined ? rest : { ...rest, config };
    const { providerInstances: _instances, ...patch } = buildProviderInstanceUpdatePatch({
      settings: ports.settings,
      instanceId: request.instanceId,
      instance: next,
    });
    const result = await ports.persist(
      { operation: "upsert", instanceId: request.instanceId, instance: next },
      patch,
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        report({
          operation: "saveProviderSetting",
          rowId: request.rowId,
          ...failureFields(squashAtomCommandFailure(result)),
        });
      }
      return false;
    }
    if (providerInstanceFieldsDropped(next, result.value.providerInstances?.[request.instanceId])) {
      report({ operation: "saveProviderSetting", rowId: request.rowId, errorTag: "FieldsDropped" });
      return false;
    }
    return true;
  };
}
