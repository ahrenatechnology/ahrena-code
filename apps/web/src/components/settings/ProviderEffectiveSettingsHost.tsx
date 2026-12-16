import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { createContext, use, type ReactElement, type ReactNode } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { providerEffectiveSettingsRead } from "../../state/providerEffectiveSettings";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { appValuesFromConfig } from "./ProviderEffectiveSettings.logic";
import { ProviderEffectiveSettingsSheet } from "./ProviderEffectiveSettingsSheet";
import {
  providerEffectiveSettingsReader,
  providerEffectiveSettingsWriter,
} from "./providerEffectiveSettingsClient";
import {
  useProviderEffectiveSettings,
  type ProviderEffectiveSettingsController,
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
  const runRead = useAtomCommand(providerEffectiveSettingsRead, { reportFailure: false });
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const read = providerEffectiveSettingsReader(environmentId, runRead);
  const save = providerEffectiveSettingsWriter({ settings, persist });
  const locale = useFormattingLocale();

  const { open, sheet } = useProviderEffectiveSettings({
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
