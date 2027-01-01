import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, EnvironmentId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import { AgentAvatarName } from "./autoIcon.ts";
import {
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_AUTO_DISPLAY_NAME,
  DEFAULT_SERVER_SETTINGS,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveAutoDisplayName,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("Auto display name setting", () => {
  it("#459/AC-1 defaults to empty on a server that never set it", () => {
    expect(decodeServerSettings({}).autoDisplayName).toBe("");
    expect(DEFAULT_SERVER_SETTINGS.autoDisplayName).toBe("");
  });

  it("#459/AC-1 trims the stored name", () => {
    expect(decodeServerSettings({ autoDisplayName: "  Ari  " }).autoDisplayName).toBe("Ari");
    expect(decodeServerSettingsPatch({ autoDisplayName: "  Ari  " }).autoDisplayName).toBe("Ari");
  });

  it("#459/AC-1 accepts forty characters and refuses forty-one", () => {
    expect(decodeServerSettings({ autoDisplayName: "a".repeat(40) }).autoDisplayName).toHaveLength(
      40,
    );
    expect(() => decodeServerSettings({ autoDisplayName: "a".repeat(41) })).toThrow();
    expect(() => decodeServerSettingsPatch({ autoDisplayName: "a".repeat(41) })).toThrow();
  });

  it("#459/AC-1 needs only the settings scope", () => {
    expect(requiredScopesForServerSettingsPatch({ autoDisplayName: "Ari" })).toEqual(
      requiredScopesForServerSettingsPatch({ frameworkAutoEnabled: false }),
    );
  });

  it("#459/AC-2 #459/AC-4 resolves the default, a set name and a cleared name", () => {
    expect(DEFAULT_AUTO_DISPLAY_NAME).toBe("Ahrena Auto");
    expect(resolveAutoDisplayName(decodeServerSettings({}))).toBe("Ahrena Auto");
    expect(resolveAutoDisplayName(decodeServerSettings({ autoDisplayName: "Ari" }))).toBe("Ari");
    expect(resolveAutoDisplayName(decodeServerSettings({ autoDisplayName: "" }))).toBe(
      "Ahrena Auto",
    );
    expect(resolveAutoDisplayName(decodeServerSettings({ autoDisplayName: "   " }))).toBe(
      "Ahrena Auto",
    );
  });
  it("#1193/AC-1 #1193/AC-2 has no image model and no Auto icon by default", () => {
    expect(DEFAULT_SERVER_SETTINGS.imageGenerationModel).toBeNull();
    expect(DEFAULT_SERVER_SETTINGS.autoIconRevision).toBe("");
  });

  it("#1193/AC-2 takes a source and model, and null to clear it", () => {
    const model = { source: "openrouter", model: "google/gemini-2.5-flash-image" } as const;
    expect(decodeServerSettings({ imageGenerationModel: model }).imageGenerationModel).toEqual(
      model,
    );
    expect(decodeServerSettingsPatch({ imageGenerationModel: null }).imageGenerationModel).toBe(
      null,
    );
    expect(() =>
      decodeServerSettingsPatch({ imageGenerationModel: { source: "elevenlabs", model: "x" } }),
    ).toThrow();
  });
});

describe("Agent avatar style setting", () => {
  it("#P1/AC-1 decodes a fresh settings file as the characters style with no custom avatars", () => {
    expect(decodeServerSettings({}).agentAvatarStyle).toBe("characters");
    expect(decodeServerSettings({}).agentAvatarRevisions).toEqual({});
  });

  it("#P1/AC-1 patches animals or custom and refuses any other style", () => {
    expect(decodeServerSettingsPatch({ agentAvatarStyle: "animals" }).agentAvatarStyle).toBe(
      "animals",
    );
    expect(decodeServerSettingsPatch({ agentAvatarStyle: "custom" }).agentAvatarStyle).toBe(
      "custom",
    );
    expect(() => decodeServerSettingsPatch({ agentAvatarStyle: "icons" })).toThrow();
    expect(requiredScopesForServerSettingsPatch({ agentAvatarStyle: "animals" })).toEqual(
      requiredScopesForServerSettingsPatch({ frameworkAutoEnabled: false }),
    );
  });

  it("#S1/AC-1 decodes a fresh settings file with no avatar state timestamp", () => {
    expect(decodeServerSettings({}).agentAvatarsUpdatedAt).toBe("");
    const stamp = "2027-01-01T12:00:00.000Z";
    expect(decodeServerSettingsPatch({ agentAvatarsUpdatedAt: stamp }).agentAvatarsUpdatedAt).toBe(
      stamp,
    );
  });

  it("#P1/AC-4 names only an agent the app has an avatar for, never Auto or a path", () => {
    const decodeName = Schema.decodeUnknownSync(AgentAvatarName);
    expect(decodeName("athena")).toBe("athena");
    expect(decodeName("atlas")).toBe("atlas");
    for (const name of ["auto", "nobody", "../athena", "athena/../../x", "", "ATHENA"]) {
      expect(() => decodeName(name)).toThrow();
    }
  });
});

describe("Auto persona setting", () => {
  it("#326/AC-1 defaults to neutral on a server that never set it", () => {
    expect(decodeServerSettings({}).autoPersona).toBe("neutral");
    expect(DEFAULT_SERVER_SETTINGS.autoPersona).toBe("neutral");
  });

  it("#326/AC-3 accepts each persona in a server settings patch and refuses an unknown one", () => {
    for (const persona of ["neutral", "product", "delivery", "custom"] as const) {
      expect(decodeServerSettingsPatch({ autoPersona: persona }).autoPersona).toBe(persona);
    }
    expect(() => decodeServerSettingsPatch({ autoPersona: "founder" })).toThrow();
  });

  it("#326/AC-3 treats the persona as a server setting that needs only the settings scope", () => {
    expect(requiredScopesForServerSettingsPatch({ autoPersona: "product" })).toEqual(
      requiredScopesForServerSettingsPatch({ frameworkAutoEnabled: false }),
    );
  });
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("ClientSettings sidebar mode", () => {
  it("#103/AC-6: a missing mode decodes to builder", () => {
    expect(decodeClientSettings({}).sidebarMode).toBe("builder");
  });

  it.each(["builder", "planner"] as const)("#103/AC-5: keeps the stored %s mode", (mode) => {
    const settings = decodeClientSettings({ sidebarMode: mode });

    expect(settings.sidebarMode).toBe(mode);
    expect(encodeClientSettings(settings).sidebarMode).toBe(mode);
  });

  it.each(["bogus", "", 3, null, ["planner"]])(
    "#103/AC-6: the unrecognised value %j decodes to builder and keeps the other settings",
    (stored) => {
      const settings = decodeClientSettings({
        sidebarMode: stored,
        sidebarChatGroupsEnabled: false,
      });

      expect(settings.sidebarMode).toBe("builder");
      expect(settings.sidebarChatGroupsEnabled).toBe(false);
    },
  );
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });

  it("enforces the Labs project allowlist without overriding a provider disable", () => {
    const other = ProviderInstanceId.make("other-account");
    const policy = {
      environmentId: EnvironmentId.make("environment-a"),
      projectId,
      revision: 1,
      enabled: true,
      targets: [{ instanceId, model: "test-model" }],
      triggers: ["subscription_quota" as const],
      maxSwitches: 2,
      billingMode: "subscription_only" as const,
    };
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectProviderRecoveryEnabled: true,
      projectProviderPolicies: { [projectId]: policy },
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        [other]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(true);
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, other)).toBe(false);
    expect(
      resolveProjectProviderInstanceEnabled(
        { ...settings, projectProviderRecoveryEnabled: false },
        projectId,
        other,
      ),
    ).toBe(true);
    expect(
      resolveProjectProviderInstanceEnabled(settings, ProjectId.make("other-project"), other),
    ).toBe(true);
    expect(
      resolveProjectProviderInstanceEnabled(
        {
          ...settings,
          providerInstances: {
            [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: false },
          },
        },
        projectId,
        instanceId,
      ),
    ).toBe(false);
    expect(() =>
      decodeServerSettingsPatch({ projectProviderPolicies: { wrong: policy } }),
    ).toThrow();
  });

  it("requires execution authority for changing the Labs gate or project policies", () => {
    for (const patch of [
      { projectProviderRecoveryEnabled: true },
      { projectProviderRecoveryEnabled: false },
      { projectProviderPolicies: {} },
    ]) {
      expect(requiredScopesForServerSettingsPatch(patch)).toEqual([
        "settings:write",
        "orchestration:operate",
      ]);
    }
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);

describe("#610/AC-4 #611/AC-2 maxHeavyAgentRuns", () => {
  it("defaults to 4", () => {
    expect(decodeServerSettings({}).maxHeavyAgentRuns).toBe(4);
  });

  it("accepts whole numbers from 1 to 20, in the settings and in a patch", () => {
    for (const limit of [1, 20]) {
      expect(decodeServerSettings({ maxHeavyAgentRuns: limit }).maxHeavyAgentRuns).toBe(limit);
      expect(decodeServerSettingsPatch({ maxHeavyAgentRuns: limit }).maxHeavyAgentRuns).toBe(limit);
    }
    for (const limit of [0, 21, 1.5]) {
      expect(() => decodeServerSettings({ maxHeavyAgentRuns: limit })).toThrow();
      expect(() => decodeServerSettingsPatch({ maxHeavyAgentRuns: limit })).toThrow();
    }
  });
});

describe("#644/AC-3 #644/AC-6 defaultExecutionEnvironmentId", () => {
  it("is unset by default, and a patch sets it and clears it", () => {
    expect(decodeServerSettings({}).defaultExecutionEnvironmentId).toBeNull();
    for (const machine of ["environment-box", null]) {
      expect(
        decodeServerSettings({ defaultExecutionEnvironmentId: machine })
          .defaultExecutionEnvironmentId,
      ).toBe(machine);
      expect(decodeServerSettingsPatch({ defaultExecutionEnvironmentId: machine })).toStrictEqual({
        defaultExecutionEnvironmentId: machine,
      });
    }
  });
});
