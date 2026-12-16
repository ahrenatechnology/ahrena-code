import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { createContext, use, type ReactElement, type ReactNode } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useEnvironmentScope } from "../../state/session";
import { appValuesFromConfig, configWithAppValue } from "./ProviderEffectiveSettings.logic";
import { ProviderEffectiveSettingsSheet } from "./ProviderEffectiveSettingsSheet";
import { providerEffectiveSettingsReader } from "./providerEffectiveSettingsClient";
import { providerInstanceFieldsDropped } from "./ProviderSettingsPanel.logic";
import { buildProviderInstanceUpdatePatch } from "./SettingsPanels.logic";
import {
  useProviderEffectiveSettings,
  type ProviderEffectiveSettingsController,
  type SaveRequest,
} from "./useProviderEffectiveSettings";

const OpenProviderSettingsContext = createContext<
  ProviderEffectiveSettingsController["open"] | null
>(null);

/** Opens an instance's settings sheet; `null` outside a host, where the entry is not shown. */
export function useOpenProviderEffectiveSettings():
  | ProviderEffectiveSettingsController["open"]
  | null {
  return use(OpenProviderSettingsContext);
}

/**
 * Holds the sheet above the access gate, so a dropped connection keeps the last values on screen
 * instead of unmounting them with the instance list.
 */
export function ProviderEffectiveSettingsHost({
  environmentId,
  environmentLabel,
  connected,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const settings = useEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const read = providerEffectiveSettingsReader(environmentId);
  const locale = useFormattingLocale();

  // The editor's own upsert, quiet: a failure shows in the row, not as a toast with the provider's text.
  const save = async ({ instanceId, driver, rowId, value }: SaveRequest): Promise<boolean> => {
    const { config: previousConfig, ...previous } = settings.providerInstances?.[instanceId] ?? {
      driver: ProviderDriverKind.make(driver),
    };
    const config = configWithAppValue(previousConfig, rowId, value);
    const next: ProviderInstanceConfig = config === undefined ? previous : { ...previous, config };
    const { providerInstances: _providerInstances, ...patch } = buildProviderInstanceUpdatePatch({
      settings,
      instanceId,
      instance: next,
      textGenerationModelSelection: undefined,
    });
    const result = await persistProviderInstance(
      { operation: "upsert", instanceId, instance: next },
      patch,
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const { errorTag, traceId } = safeErrorLogAttributes(squashAtomCommandFailure(result));
        console.warn("Failed to save provider setting", {
          operation: "save-provider-setting",
          rowId,
          errorTag,
          traceId,
        });
      }
      return false;
    }
    return !providerInstanceFieldsDropped(next, result.value.providerInstances?.[instanceId]);
  };

  const { open, sheet } = useProviderEffectiveSettings({
    environmentId,
    environmentLabel,
    connected,
    canEdit: canWrite && canManage,
    read,
    save,
    appValues: (instanceId) =>
      appValuesFromConfig(settings.providerInstances?.[instanceId]?.config),
    formatTime: (at) =>
      new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(at),
  });

  return (
    <OpenProviderSettingsContext value={open}>
      {children}
      {sheet ? <ProviderEffectiveSettingsSheet {...sheet} /> : null}
    </OpenProviderSettingsContext>
  );
}
