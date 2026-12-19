import {
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { CursorDriver } from "@t3tools/provider-cursor/server";
import { KiroDriver } from "@t3tools/provider-kiro/server";
import { OpenCodeDriver } from "@t3tools/provider-opencode/server/driver";
import { PiDriver } from "@t3tools/provider-pi/server/driver";
import { describe, expect, it } from "vite-plus/test";

import { ClaudeDriver } from "./Drivers/ClaudeDriver.ts";
import { CodexDriver } from "./Drivers/CodexDriver.ts";
import {
  resolveProviderEffectiveSettings,
  type ProviderEffectiveSettingsInput,
} from "./ProviderEffectiveSettings.ts";

// The drivers' own kinds, so a rename in a driver breaks these tests instead of the resolver going quiet.
const CLAUDE = ClaudeDriver.driverKind;
const CODEX = CodexDriver.driverKind;

const resolve = (
  driver: ProviderDriverKind,
  overrides: Partial<Omit<ProviderEffectiveSettingsInput, "driver">> = {},
) =>
  resolveProviderEffectiveSettings({
    driver,
    appConfig: {},
    appIdleCompaction: { compactIdleThreads: false },
    hostEnv: {},
    canEdit: true,
    ...overrides,
  });

const claudeFile = (content: unknown) => ({
  path: "~/.claude/settings.json",
  state: { status: "read", content } as const,
});
const codexFile = (content: unknown) => ({
  path: "~/.codex/config.toml",
  state: { status: "read", content } as const,
});

const row = (result: ReturnType<typeof resolve>, id: string) =>
  result.rows.find((candidate) => candidate.id === id);
const ids = (result: ReturnType<typeof resolve>) => result.rows.map((candidate) => candidate.id);

const PROVIDER_ROW_IDS = ["model", "reasoningEffort", "contextWindow", "autoCompaction"];

describe("provider effective settings", () => {
  describe("Claude", () => {
    const file = claudeFile({
      model: "opus",
      effortLevel: "high",
      permissions: { defaultMode: "acceptEdits" },
    });

    it("lists model, effort, window, compaction, permission mode, then the app's own rows", () => {
      const result = resolve(CLAUDE, { file, appConfig: { autoCompactWindow: "300000" } });
      expect(ids(result)).toEqual([
        ...PROVIDER_ROW_IDS,
        "permissionMode",
        "idleCompaction",
        "launchArgs",
        "binaryPath",
      ]);
    });

    it("reads model, effort and permission mode from the provider file, read-only", () => {
      const result = resolve(CLAUDE, { file });
      for (const [id, key, value] of [
        ["model", "model", "opus"],
        ["reasoningEffort", "effortLevel", "high"],
        ["permissionMode", "permissions.defaultMode", "acceptEdits"],
      ] as const) {
        expect(row(result, id)).toEqual({
          id,
          key,
          value,
          source: "providerFile",
          sourcePath: "~/.claude/settings.json",
          editable: false,
        });
      }
      expect(row(result, "contextWindow")).toEqual({
        id: "contextWindow",
        source: "providerDefault",
        editable: false,
      });
    });

    it("takes auto-compaction from the app setting over the host variable and the file", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({
          autoCompactWindow: 200000,
          env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "250000" },
        }),
        appConfig: { autoCompactWindow: "300000" },
        hostEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" },
      });
      expect(row(result, "autoCompaction")).toEqual({
        id: "autoCompaction",
        key: "autoCompactWindow",
        value: "300000",
        source: "appSetting",
        editable: true,
      });
    });

    it("takes auto-compaction from the file env block, then the host variable, then the file key", () => {
      const fileKey = { autoCompactWindow: 200000 };
      const fromFileEnv = resolve(CLAUDE, {
        file: claudeFile({ ...fileKey, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "250000" } }),
        hostEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" },
      });
      expect(row(fromFileEnv, "autoCompaction")).toMatchObject({
        key: "env.CLAUDE_CODE_AUTO_COMPACT_WINDOW",
        value: "250000",
        source: "providerFile",
        sourcePath: "~/.claude/settings.json",
        editable: true,
      });
      const fromHost = resolve(CLAUDE, {
        file: claudeFile(fileKey),
        hostEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" },
      });
      expect(row(fromHost, "autoCompaction")).toEqual({
        id: "autoCompaction",
        key: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
        value: "400000",
        source: "hostEnv",
        editable: true,
      });
      const fromFileKey = resolve(CLAUDE, { file: claudeFile(fileKey) });
      expect(row(fromFileKey, "autoCompaction")).toMatchObject({
        key: "autoCompactWindow",
        value: "200000",
        source: "providerFile",
        editable: true,
      });
    });

    it("ignores a window outside 100000..1000000 and falls through to the next source", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({ autoCompactWindow: 250000 }),
        hostEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "50" },
      });
      expect(row(result, "autoCompaction")).toMatchObject({
        value: "250000",
        source: "providerFile",
      });
    });

    it("looks the model up in modelSettings by its name without the [1m] suffix, as the adapter does", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({
          model: "claude-opus-4-6[1m]",
          modelSettings: { "claude-opus-4-6": { autoCompactWindow: 300000 } },
          autoCompactWindow: 200000,
        }),
      });
      expect(row(result, "autoCompaction")).toMatchObject({
        value: "300000",
        source: "providerFile",
        key: "modelSettings.claude-opus-4-6.autoCompactWindow",
      });
    });

    it("falls back to the provider default, still editable, when nothing sets a window", () => {
      expect(row(resolve(CLAUDE, { file }), "autoCompaction")).toEqual({
        id: "autoCompaction",
        source: "providerDefault",
        editable: true,
      });
    });

    it("shows compaction turned off, and not editable because an app window would not apply", () => {
      for (const [source, input] of [
        ["hostEnv", { hostEnv: { DISABLE_AUTO_COMPACT: "1" } }],
        ["hostEnv", { hostEnv: { DISABLE_COMPACT: "true" } }],
        ["providerFile", { file: claudeFile({ env: { DISABLE_AUTO_COMPACT: "yes" } }) }],
        ["providerFile", { file: claudeFile({ autoCompactEnabled: false }) }],
      ] as const) {
        const result = resolve(CLAUDE, { ...input, appConfig: { autoCompactWindow: "300000" } });
        expect(row(result, "autoCompaction")).toMatchObject({
          source,
          disabled: true,
          editable: false,
        });
        expect(row(result, "autoCompaction")).not.toHaveProperty("value");
      }
    });

    it("lists the app's own settings, set ones from the app and empty ones as provider default", () => {
      const result = resolve(CLAUDE, {
        appConfig: { idleCompaction: "onReturn", launchArgs: "--chrome", binaryPath: "" },
      });
      expect(row(result, "idleCompaction")).toEqual({
        id: "idleCompaction",
        key: "idleCompaction",
        value: "onReturn",
        source: "appSetting",
        editable: true,
      });
      expect(row(result, "launchArgs")).toEqual({
        id: "launchArgs",
        key: "launchArgs",
        source: "appSetting",
        editable: true,
      });
      expect(row(result, "binaryPath")).toEqual({
        id: "binaryPath",
        key: "binaryPath",
        source: "providerDefault",
        editable: true,
      });
    });

    describe("Compact idle threads follows the app-wide mode unless the instance sets one", () => {
      const idle = (
        appConfig: unknown,
        appIdleCompaction: Partial<ProviderEffectiveSettingsInput["appIdleCompaction"]>,
        canEdit = true,
      ) =>
        row(
          resolve(CLAUDE, {
            appConfig,
            appIdleCompaction: { compactIdleThreads: false, ...appIdleCompaction },
            canEdit,
          }),
          "idleCompaction",
        );

      it("shows the app-wide mode, from the app setting, when the instance value is unset or default", () => {
        for (const appConfig of [{}, { idleCompaction: "default" }, { idleCompaction: "bogus" }]) {
          expect(idle(appConfig, { idleCompaction: "beforeCacheExpires" })).toEqual({
            id: "idleCompaction",
            key: "idleCompaction",
            value: "beforeCacheExpires",
            source: "appSetting",
            editable: true,
          });
        }
      });

      it("reads the legacy switch the way the app does", () => {
        expect(idle({}, { compactIdleThreads: true })).toMatchObject({
          value: "beforeCacheExpires",
        });
        expect(idle({}, { compactIdleThreads: false })).toMatchObject({ value: "onReturn" });
        expect(idle({}, { compactIdleThreads: "off" })).toMatchObject({ value: "off" });
      });

      it("keeps the instance value over the app-wide mode", () => {
        expect(idle({ idleCompaction: "off" }, { idleCompaction: "onReturn" })).toMatchObject({
          value: "off",
          source: "appSetting",
        });
      });

      it("is read-only with limited permissions", () => {
        expect(idle({}, { idleCompaction: "off" }, false)).toMatchObject({
          value: "off",
          editable: false,
        });
      });

      it("does not count as something configured on this instance when it only follows the app", () => {
        expect(resolve(CLAUDE).nothingConfigured).toBe(true);
        expect(resolve(CLAUDE, { appConfig: { idleCompaction: "off" } }).nothingConfigured).toBe(
          false,
        );
      });
    });
  });

  describe("Claude instance environment", () => {
    const WINDOW = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";
    const variable = (name: string, value: string, sensitive = false) => ({
      name,
      value,
      sensitive,
    });

    it("reads a stored Claude instance: the provider rows and the app rows are present", () => {
      const stored: ProviderInstanceConfig = {
        driver: ClaudeDriver.driverKind,
        enabled: true,
        environment: [variable(WINDOW, "450000")],
        config: {
          enabled: true,
          binaryPath: "/opt/claude/bin/claude",
          homePath: "/home/dev/.claude-work",
          launchArgs: "--chrome",
          idleCompaction: "off",
        },
      };
      const result = resolveProviderEffectiveSettings({
        driver: stored.driver,
        appConfig: stored.config,
        instanceEnvironment: stored.environment,
        appIdleCompaction: { compactIdleThreads: false },
        file: claudeFile({ model: "opus", permissions: { defaultMode: "plan" } }),
        hostEnv: {},
        canEdit: true,
      });
      expect(ProviderInstanceId.make("claude_work")).toBeDefined();
      expect(ids(result)).toEqual([
        ...PROVIDER_ROW_IDS,
        "permissionMode",
        "idleCompaction",
        "launchArgs",
        "binaryPath",
      ]);
      expect(row(result, "model")).toMatchObject({ value: "opus", source: "providerFile" });
      expect(row(result, "permissionMode")).toMatchObject({ value: "plan" });
      expect(row(result, "autoCompaction")).toMatchObject({
        value: "450000",
        source: "appSetting",
      });
      expect(row(result, "idleCompaction")).toMatchObject({ value: "off", source: "appSetting" });
      expect(row(result, "launchArgs")).toMatchObject({ source: "appSetting", editable: true });
      expect(row(result, "binaryPath")).toMatchObject({
        value: "/opt/claude/bin/claude",
        source: "appSetting",
        editable: true,
      });
      expect(result.nothingConfigured).toBe(false);
    });

    it("lets the instance variable win over the host variable, as an app setting, read-only", () => {
      const result = resolve(CLAUDE, {
        instanceEnvironment: [variable(WINDOW, "450000")],
        hostEnv: { [WINDOW]: "400000" },
      });
      expect(row(result, "autoCompaction")).toEqual({
        id: "autoCompaction",
        key: WINDOW,
        value: "450000",
        source: "appSetting",
        editable: false,
      });
      expect(result.nothingConfigured).toBe(false);
    });

    it("keeps the app setting over the instance variable, and the file env block over both", () => {
      const withApp = resolve(CLAUDE, {
        appConfig: { autoCompactWindow: "300000" },
        instanceEnvironment: [variable(WINDOW, "450000")],
      });
      expect(row(withApp, "autoCompaction")).toMatchObject({
        key: "autoCompactWindow",
        value: "300000",
        editable: true,
      });
      const withFile = resolve(CLAUDE, {
        file: claudeFile({ env: { [WINDOW]: "250000" } }),
        instanceEnvironment: [variable(WINDOW, "450000")],
      });
      expect(row(withFile, "autoCompaction")).toMatchObject({
        key: `env.${WINDOW}`,
        value: "250000",
        source: "providerFile",
      });
    });

    it("ignores an out-of-range instance value without falling back to the host variable it shadows", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({ autoCompactWindow: 200000 }),
        instanceEnvironment: [variable(WINDOW, "50")],
        hostEnv: { [WINDOW]: "400000" },
      });
      expect(row(result, "autoCompaction")).toMatchObject({
        value: "200000",
        source: "providerFile",
      });
    });

    it("shows compaction off from an instance variable, and an instance 0 overrides a host 1", () => {
      const off = resolve(CLAUDE, {
        instanceEnvironment: [variable("DISABLE_AUTO_COMPACT", "1")],
        appConfig: { autoCompactWindow: "300000" },
      });
      expect(row(off, "autoCompaction")).toEqual({
        id: "autoCompaction",
        key: "DISABLE_AUTO_COMPACT",
        source: "appSetting",
        disabled: true,
        editable: false,
      });
      const overridden = resolve(CLAUDE, {
        instanceEnvironment: [variable("DISABLE_COMPACT", "0")],
        hostEnv: { DISABLE_COMPACT: "1" },
      });
      expect(row(overridden, "autoCompaction")).not.toHaveProperty("disabled");
    });

    it("never surfaces a non-whitelisted variable, nor the environment", () => {
      const secret = "sk-ant-api03-SECRETSECRETSECRETSECRET";
      const result = resolve(CLAUDE, {
        instanceEnvironment: [
          variable("ANTHROPIC_API_KEY", secret),
          variable("HTTPS_PROXY", "http://alice:p@ss@proxy.local"),
        ],
        hostEnv: { [WINDOW]: "400000" },
      });
      expect(row(result, "autoCompaction")).toMatchObject({ value: "400000", source: "hostEnv" });
      const wire = JSON.stringify(result);
      for (const leaked of [secret, "alice", "proxy.local", "ANTHROPIC_", "HTTPS_PROXY"]) {
        expect(wire).not.toContain(leaked);
      }
    });

    it("shows a sensitive window variable as set without its value, and does not read the host", () => {
      const result = resolve(CLAUDE, {
        instanceEnvironment: [variable(WINDOW, "900000", true)],
        hostEnv: { [WINDOW]: "400000" },
      });
      expect(row(result, "autoCompaction")).toEqual({
        id: "autoCompaction",
        key: WINDOW,
        source: "appSetting",
        sensitive: true,
        editable: false,
      });
      expect(result.nothingConfigured).toBe(false);
      const wire = JSON.stringify(result);
      for (const leaked of ["900000", "400000"]) expect(wire).not.toContain(leaked);
    });

    it("shows a secret-reference DISABLE_COMPACT as set without its value, ahead of the window", () => {
      const result = resolve(CLAUDE, {
        appConfig: { autoCompactWindow: "300000" },
        instanceEnvironment: [
          {
            name: "DISABLE_COMPACT",
            value: { provider: SecretProviderId.make("vault"), reference: "claude/disable" },
            sensitive: true,
          },
        ],
        hostEnv: { [WINDOW]: "400000" },
      });
      const hidden = row(result, "autoCompaction");
      expect(hidden).toEqual({
        id: "autoCompaction",
        key: "DISABLE_COMPACT",
        source: "appSetting",
        sensitive: true,
        editable: false,
      });
      expect(JSON.stringify(result)).not.toContain("claude/disable");
    });

    it("lets a visible DISABLE_AUTO_COMPACT decide off before a hidden DISABLE_COMPACT", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({ env: { DISABLE_AUTO_COMPACT: "1" } }),
        instanceEnvironment: [variable("DISABLE_COMPACT", "1", true)],
      });
      expect(row(result, "autoCompaction")).toMatchObject({
        key: "env.DISABLE_AUTO_COMPACT",
        source: "providerFile",
        disabled: true,
      });
      expect(row(result, "autoCompaction")).not.toHaveProperty("sensitive");
    });

    it("lets the file's autoCompactEnabled false decide off before a hidden DISABLE_COMPACT", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({ autoCompactEnabled: false }),
        instanceEnvironment: [variable("DISABLE_COMPACT", "1", true)],
      });
      expect(row(result, "autoCompaction")).toMatchObject({
        key: "autoCompactEnabled",
        source: "providerFile",
        disabled: true,
      });
      expect(row(result, "autoCompaction")).not.toHaveProperty("sensitive");
    });

    it("shows a hidden DISABLE_COMPACT as the withheld row when nothing visible decides off", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({ env: { DISABLE_AUTO_COMPACT: "0" } }),
        instanceEnvironment: [variable("DISABLE_COMPACT", "1", true)],
      });
      expect(row(result, "autoCompaction")).toEqual({
        id: "autoCompaction",
        key: "DISABLE_COMPACT",
        source: "appSetting",
        sensitive: true,
        editable: false,
      });
    });

    it("shows a hidden DISABLE_AUTO_COMPACT the same way, and lets a later plain variable of the name win", () => {
      const hidden = resolve(CLAUDE, {
        instanceEnvironment: [variable("DISABLE_AUTO_COMPACT", "1", true)],
      });
      expect(row(hidden, "autoCompaction")).toMatchObject({
        key: "DISABLE_AUTO_COMPACT",
        sensitive: true,
      });
      const replaced = resolve(CLAUDE, {
        instanceEnvironment: [
          variable("DISABLE_AUTO_COMPACT", "1", true),
          variable("DISABLE_AUTO_COMPACT", "0"),
        ],
      });
      expect(row(replaced, "autoCompaction")).not.toHaveProperty("sensitive");
    });
  });

  describe("Codex", () => {
    const file = codexFile({
      model: "gpt-5-codex",
      model_reasoning_effort: "high",
      model_auto_compact_token_limit: 200000,
      approval_policy: "on-request",
      sandbox_mode: "workspace-write",
    });

    it("lists the config.toml keys read-only, then binary path and launch arguments as app rows", () => {
      const result = resolve(CODEX, { file, appConfig: { binaryPath: "/opt/codex" } });
      expect(ids(result)).toEqual([
        ...PROVIDER_ROW_IDS,
        "permissionMode",
        "sandboxMode",
        "binaryPath",
        "launchArgs",
      ]);
      for (const [id, key, value] of [
        ["model", "model", "gpt-5-codex"],
        ["reasoningEffort", "model_reasoning_effort", "high"],
        ["autoCompaction", "model_auto_compact_token_limit", "200000"],
        ["permissionMode", "approval_policy", "on-request"],
        ["sandboxMode", "sandbox_mode", "workspace-write"],
      ] as const) {
        expect(row(result, id)).toEqual({
          id,
          key,
          value,
          source: "providerFile",
          sourcePath: "~/.codex/config.toml",
          editable: false,
        });
      }
      expect(row(result, "contextWindow")).toMatchObject({
        source: "providerDefault",
        editable: false,
      });
      expect(row(result, "binaryPath")).toMatchObject({
        value: "/opt/codex",
        source: "appSetting",
        editable: true,
      });
      expect(row(result, "launchArgs")).toMatchObject({
        source: "providerDefault",
        editable: true,
      });
    });

    it("reads model_context_window when the file sets it", () => {
      const result = resolve(CODEX, { file: codexFile({ model_context_window: 272000 }) });
      expect(row(result, "contextWindow")).toMatchObject({
        key: "model_context_window",
        value: "272000",
        source: "providerFile",
      });
    });

    it("reads top-level keys only, not a profile's", () => {
      const result = resolve(CODEX, {
        file: codexFile({ profiles: { work: { model: "other" } } }),
      });
      expect(row(result, "model")).toMatchObject({ source: "providerDefault" });
    });

    it("keeps a granular approval policy out of the row and marks the row unreadable", () => {
      const result = resolve(CODEX, {
        file: codexFile({ approval_policy: { granular: { sandbox_approval: true } } }),
      });
      expect(row(result, "permissionMode")).toMatchObject({ unreadable: true, editable: false });
      expect(row(result, "permissionMode")).not.toHaveProperty("value");
    });
  });

  describe("providers that expose nothing", () => {
    it.each([
      [KiroDriver.driverKind, ["binaryPath"]],
      [CursorDriver.driverKind, []],
      [OpenCodeDriver.driverKind, ["binaryPath"]],
      [PiDriver.driverKind, ["binaryPath", "launchArgs"]],
      [ProviderDriverKind.make("someFutureDriver"), []],
    ])("%s says not exposed and lists its app rows", (driver, appRows) => {
      const result = resolve(driver, { appConfig: { binaryPath: "/x", launchArgs: "--a" } });
      expect(ids(result)).toEqual([...PROVIDER_ROW_IDS, "permissionMode", ...appRows]);
      for (const id of [...PROVIDER_ROW_IDS, "permissionMode"]) {
        expect(row(result, id)).toEqual({ id, source: "notExposed", editable: false });
      }
      for (const id of appRows) {
        expect(row(result, id)).toMatchObject({ source: "appSetting", editable: true });
      }
    });
  });

  describe("missing, unreadable and empty sources", () => {
    it("falls back to defaults and says nothing is configured when no file and nothing set", () => {
      const result = resolve(CLAUDE, {
        file: { path: "~/.claude/settings.json", state: { status: "missing" } },
      });
      expect(result).toMatchObject({
        nothingConfigured: true,
        limitedPermissions: false,
        unreadableFiles: [],
      });
      for (const id of [...PROVIDER_ROW_IDS, "permissionMode"]) {
        expect(row(result, id)).toMatchObject({ source: "providerDefault" });
      }
    });

    it("is configured as soon as one source sets something", () => {
      expect(resolve(CLAUDE, { hostEnv: { DISABLE_AUTO_COMPACT: "1" } }).nothingConfigured).toBe(
        false,
      );
      expect(resolve(CLAUDE, { appConfig: { launchArgs: "--chrome" } }).nothingConfigured).toBe(
        false,
      );
    });

    it("reads the stored, undecoded instance config: empty means nothing configured, one app field means configured", () => {
      expect(resolve(CLAUDE, { appConfig: {} }).nothingConfigured).toBe(true);
      for (const stored of [undefined, null, "", []]) {
        const result = resolve(CLAUDE, { appConfig: stored });
        expect(result.nothingConfigured).toBe(true);
        expect(row(result, "binaryPath")).toMatchObject({ source: "providerDefault" });
      }
      const set = resolve(CLAUDE, { appConfig: { binaryPath: "/opt/claude" } });
      expect(set.nothingConfigured).toBe(false);
      expect(row(set, "binaryPath")).toMatchObject({ source: "appSetting", value: "/opt/claude" });
      expect(resolve(CLAUDE, { appConfig: { binaryPath: "" } }).nothingConfigured).toBe(true);
    });

    it("names an unreadable file, blanks the rows that depend on it and keeps the others", () => {
      const result = resolve(CLAUDE, {
        file: {
          path: "~/.claude/settings.json",
          state: { status: "unreadable", reason: "permissionDenied" },
        },
        appConfig: { autoCompactWindow: "300000" },
        hostEnv: {},
      });
      expect(result.unreadableFiles).toEqual([
        { path: "~/.claude/settings.json", reason: "permissionDenied" },
      ]);
      expect(result.nothingConfigured).toBe(false);
      for (const id of ["model", "reasoningEffort", "permissionMode"]) {
        expect(row(result, id)).toEqual({
          id,
          key: expect.any(String),
          source: "providerFile",
          sourcePath: "~/.claude/settings.json",
          editable: false,
          unreadable: true,
        });
      }
      expect(row(result, "autoCompaction")).toMatchObject({
        value: "300000",
        source: "appSetting",
      });
      expect(row(result, "contextWindow")).toMatchObject({ source: "providerDefault" });
    });

    it("keeps host-variable compaction when the file is unreadable", () => {
      const result = resolve(CLAUDE, {
        file: {
          path: "~/.claude/settings.json",
          state: { status: "unreadable", reason: "invalidContent" },
        },
        hostEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" },
      });
      expect(row(result, "autoCompaction")).toMatchObject({ value: "400000", source: "hostEnv" });
    });
  });

  describe("limited permissions", () => {
    it("makes every row read-only and says so", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({ model: "opus" }),
        appConfig: { autoCompactWindow: "300000", launchArgs: "--chrome" },
        canEdit: false,
      });
      expect(result.limitedPermissions).toBe(true);
      expect(result.rows.every((candidate) => !candidate.editable)).toBe(true);
    });
  });

  describe("nothing secret leaves", () => {
    const secret = "sk-ant-api03-SECRETSECRETSECRETSECRET";

    it("surfaces only whitelisted keys, never the file, env or app config objects", () => {
      const result = resolve(CLAUDE, {
        file: claudeFile({
          model: "opus",
          apiKeyHelper: "/bin/get-key",
          env: {
            ANTHROPIC_API_KEY: secret,
            ANTHROPIC_AUTH_TOKEN: secret,
            CLAUDE_CODE_AUTO_COMPACT_WINDOW: "250000",
          },
        }),
        hostEnv: { ANTHROPIC_API_KEY: secret, AWS_SECRET_ACCESS_KEY: secret, HOME: "/Users/x" },
        appConfig: { apiKey: secret, serverPassword: secret, homePath: "/Users/x/.claude" },
      });
      const wire = JSON.stringify(result);
      expect(wire).not.toContain(secret);
      expect(wire).not.toContain("apiKeyHelper");
      expect(wire).not.toContain("/Users/x");
      expect(wire).not.toContain("ANTHROPIC_");
    });

    it("never returns a credential-like value from a whitelisted file key", () => {
      const result = resolve(CLAUDE, { file: claudeFile({ model: secret }) });
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(row(result, "model")).toMatchObject({ unreadable: true });
    });

    it("never carries a value on the launch arguments row, whatever the stored config holds", () => {
      const stored = [
        "--proxy http://alice:p@ss@proxy.local:8080",
        `--settings '{"env":{"ANTHROPIC_AUTH_TOKEN":"sk-ant-x"}}'`,
        `--api-key ${secret} --chrome`,
      ];
      for (const launchArgs of stored) {
        for (const driver of [CLAUDE, CODEX, PiDriver.driverKind]) {
          const result = resolve(driver, { appConfig: { launchArgs } });
          expect(row(result, "launchArgs")).toEqual({
            id: "launchArgs",
            key: "launchArgs",
            source: "appSetting",
            editable: true,
          });
          const wire = JSON.stringify(result);
          for (const leaked of ["alice", "p@ss", "proxy.local", "sk-ant-x", "ANTHROPIC_", secret]) {
            expect(wire).not.toContain(leaked);
          }
        }
      }
    });
  });
});
