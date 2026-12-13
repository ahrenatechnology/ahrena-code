import {
  ProjectId,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { providerInstanceEntriesFor } from "../../providerInstances";
import {
  resolveDefaultModelSettingsPresentation,
  modelForDefaultAccount,
} from "./ProjectDefaultsSettings.logic";

const claudeId = ProviderInstanceId.make("claudeAgent");
const high = [{ id: "effort", value: "high" }];
const savedClaude = createModelSelection(claudeId, "claude-opus-4-8", high);
function provider(input: {
  instanceId: string;
  driver: string;
  enabled?: boolean;
  availability?: ServerProvider["availability"];
  models: ReadonlyArray<string>;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: "ready",
    ...(input.availability ? { availability: input.availability } : {}),
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: input.models.map((slug, index) => ({
      slug,
      name: slug,
      isCustom: false,
      ...(index === 0 ? { isDefault: true } : {}),
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  };
}

const claudeAndCodex = [
  provider({ instanceId: "codex", driver: "codex", models: ["gpt-5.6"] }),
  provider({ instanceId: "claudeAgent", driver: "claudeAgent", models: ["claude-opus-4-8"] }),
];

function present(
  providers: ReadonlyArray<ServerProvider>,
  overrides: Partial<UnifiedSettings> = {},
) {
  const settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    defaultModelSelection: savedClaude,
    ...overrides,
  };
  return resolveDefaultModelSettingsPresentation({
    entries: providerInstanceEntriesFor(providers, settings, null),
    providers,
    settings,
    projectId: null,
  });
}

const claudeOff: Partial<UnifiedSettings> = {
  providerInstances: {
    [claudeId]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: false },
  },
};

describe("resolveDefaultModelSettingsPresentation", () => {
  it("keeps the saved model and explains why when its provider cannot run", () => {
    const withoutClaude = claudeAndCodex.filter((entry) => entry.instanceId !== claudeId);
    const claudeUnavailable = claudeAndCodex.map((entry) =>
      entry.instanceId === claudeId ? { ...entry, availability: "unavailable" as const } : entry,
    );
    // Settings turn Claude off before the server snapshot reflects it.
    expect(present(claudeAndCodex, claudeOff)).toEqual({
      selection: savedClaude,
      providerNote: "Claude is turned off.",
    });
    expect(present(claudeUnavailable)).toEqual({
      selection: savedClaude,
      providerNote: "Claude is unavailable.",
    });
    expect(present(withoutClaude)).toEqual({
      selection: savedClaude,
      providerNote: "This provider is not available on this environment.",
    });
  });
});

it("chooses a catalog model for a permitted default account without carrying another account's options", () => {
  const entries = providerInstanceEntriesFor(claudeAndCodex, DEFAULT_UNIFIED_SETTINGS, null);
  const codex = entries.find((entry) => entry.instanceId === "codex")!;
  expect(modelForDefaultAccount(codex, savedClaude, () => null)).toEqual({
    instanceId: "codex",
    model: "gpt-5.6",
  });
  expect(
    modelForDefaultAccount(codex, savedClaude, () => "Unavailable on another environment"),
  ).toBeNull();
  expect(modelForDefaultAccount({ ...codex, enabled: false }, savedClaude, () => null)).toBeNull();
  expect(modelForDefaultAccount({ ...codex, models: [] }, savedClaude, () => null)).toBeNull();
});

it("keeps an inherited disallowed default visible but offers only permitted accounts for new selection", () => {
  const projectId = ProjectId.make("project");
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    defaultModelSelection: savedClaude,
    projectProviderRecoveryEnabled: true,
    projectProviderPolicies: {
      [projectId]: {
        environmentId: EnvironmentId.make("local"),
        projectId,
        revision: 1,
        enabled: true,
        targets: [{ instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6" }],
        triggers: [],
        maxSwitches: 1,
        billingMode: "subscription_only",
      },
    },
  };
  const entries = providerInstanceEntriesFor(claudeAndCodex, settings, projectId);
  const presentation = resolveDefaultModelSettingsPresentation({
    entries,
    providers: claudeAndCodex,
    settings,
    projectId,
  });
  expect(presentation.selection).toEqual(savedClaude);
  expect(presentation.providerNote).not.toBeNull();
  expect(entries.filter((entry) => entry.enabled).map((entry) => entry.instanceId)).toEqual([
    "codex",
  ]);
  const automatic = resolveDefaultModelSettingsPresentation({
    entries,
    providers: claudeAndCodex,
    settings: { ...settings, defaultModelSelection: null },
    projectId,
  });
  expect(automatic.selection?.instanceId).toBe("codex");
  expect(settings.defaultModelSelection).toEqual(savedClaude);
});
