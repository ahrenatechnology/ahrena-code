import type { ModelSelection, ProjectId, ServerProvider } from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { mSource, msg } from "gt-react";

import { resolveEffectiveDefaultModelSelection } from "../../modelSelection";
import {
  resolveDefaultProviderModelSelection,
  resolveProjectDefaultProviderModelSelection,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import type { MessageResolver } from "../../i18n/messages";

export interface DefaultModelSettingsPresentation {
  readonly selection: ModelSelection | null;
  /** Set when the saved model's provider cannot run; effort stays hidden until it can. */
  readonly providerNote: string | null;
}

export function resolveDefaultModelSettingsPresentation(
  input: {
    readonly entries: ReadonlyArray<ProviderInstanceEntry>;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly settings: UnifiedSettings;
    readonly projectId: ProjectId | null;
  },
  resolve: MessageResolver = mSource,
): DefaultModelSettingsPresentation {
  const saved = input.settings.defaultModelSelection;
  if (saved === null) {
    const automatic = resolveProjectDefaultProviderModelSelection(
      input.providers,
      input.settings,
      input.projectId,
    );
    return {
      selection: automatic
        ? resolveEffectiveDefaultModelSelection(input.settings, input.providers, automatic)
        : null,
      providerNote: null,
    };
  }

  const savedEntry = input.entries.find((entry) => entry.instanceId === saved.instanceId);
  const resolved = resolveDefaultProviderModelSelection(input.providers, saved);
  // Settings can turn a provider off before the server snapshot catches up, so check both.
  if (
    !savedEntry?.enabled ||
    !savedEntry.isAvailable ||
    resolved?.instanceId !== saved.instanceId
  ) {
    return { selection: saved, providerNote: providerNote(savedEntry, resolve) };
  }
  return {
    selection: resolveEffectiveDefaultModelSelection(input.settings, input.providers, resolved),
    providerNote: null,
  };
}

function providerNote(entry: ProviderInstanceEntry | undefined, resolve: MessageResolver): string {
  if (!entry) return resolve(msg("This provider is not available on this environment."));
  if (!entry.enabled) return resolve(msg`${{ provider: entry.displayName }} is turned off.`);
  return resolve(msg`${{ provider: entry.displayName }} is unavailable.`);
}

/** Account changes keep the model only when its live catalog and every scoped destination allow it. */
export function modelForDefaultAccount(
  entry: ProviderInstanceEntry,
  previous: ModelSelection | null,
  disabledReason: (instanceId: ProviderInstanceEntry["instanceId"], model: string) => string | null,
): ModelSelection | null {
  if (!entry.enabled || !entry.isAvailable) return null;
  const models = entry.models.filter(
    (model) => disabledReason(entry.instanceId, model.slug) === null,
  );
  const model =
    models.find((candidate) => candidate.slug === previous?.model) ??
    models.find((candidate) => candidate.isDefault) ??
    models[0];
  if (!model) return null;
  return previous?.instanceId === entry.instanceId && previous.model === model.slug
    ? previous
    : { instanceId: entry.instanceId, model: model.slug };
}
