import {
  globalIdleCompaction,
  type ProviderDriverKind,
  type ProviderInstanceEnvironment,
  type ProviderEffectiveSettings,
  type ProviderSettingRow,
  type ProviderSettingRowId,
  type ProviderSettingsFileFailure,
  type ServerSettings,
} from "@t3tools/contracts";

export type ProviderSettingsFileState =
  | { readonly status: "missing" }
  | { readonly status: "unreadable"; readonly reason: ProviderSettingsFileFailure }
  | { readonly status: "read"; readonly content: unknown };

export interface ProviderEffectiveSettingsInput {
  readonly driver: ProviderDriverKind;
  /**
   * The stored, undecoded provider instance config (`ProviderInstanceConfig.config`), so a driver's
   * decoding fallback never passes for an app setting. Only the whitelisted app settings are read
   * from it; anything that is not an object counts as empty.
   */
  readonly appConfig: unknown;
  /**
   * The app-wide idle compaction mode (Providers > Advanced), as the server settings carry it,
   * which the instance follows while its own `idleCompaction` is unset or "default".
   */
  readonly appIdleCompaction: Pick<ServerSettings, "compactIdleThreads" | "idleCompaction">;
  /** The provider's user settings file, parsed by the caller; `path` is its display path. */
  readonly file?: { readonly path: string; readonly state: ProviderSettingsFileState };
  /**
   * The instance's own app-stored environment (`ProviderInstanceConfig.environment`), which the
   * driver merges over the host environment. Only the whitelisted variables are read from it, and
   * a sensitive one or a secret reference shows as set, without its value.
   */
  readonly instanceEnvironment?: ProviderInstanceEnvironment | undefined;
  /** The host environment. Only the whitelisted variables are read from it. */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  readonly canEdit: boolean;
}

type Source = ProviderSettingRow["source"];
type FileSource = NonNullable<ProviderEffectiveSettingsInput["file"]>;
type Content = Readonly<Record<string, unknown>>;

const SAFE_VALUE = /^[\w.:/[\]-]{1,100}$/;
const CREDENTIAL_LIKE =
  /^(?:(?:sk|pk|rk)[-_]|gh[pousr]_|xox[a-z]-|AKIA[0-9A-Z]{8,}|eyJ[\w-]{10,})/i;
const IDLE_COMPACTION_MODES = ["onReturn", "beforeCacheExpires", "off"];
const COMPACTION_ENV_NAMES = [
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  "DISABLE_AUTO_COMPACT",
  "DISABLE_COMPACT",
];
const MIN_WINDOW = 100_000;
const MAX_WINDOW = 1_000_000;

const isRecord = (value: unknown): value is Content =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const lookup = (content: Content, path: ReadonlyArray<string>): unknown => {
  let current: unknown = content;
  for (const segment of path) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
};

/** A displayable value from a file: a short plain token or a number, never credential-like. */
const displayValue = (raw: unknown): string | undefined => {
  if (typeof raw === "number") return Number.isFinite(raw) ? String(raw) : undefined;
  return typeof raw === "string" && SAFE_VALUE.test(raw) && !CREDENTIAL_LIKE.test(raw)
    ? raw
    : undefined;
};

const validWindow = (raw: unknown): string | undefined =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= MIN_WINDOW && raw <= MAX_WINDOW
    ? String(raw)
    : undefined;

// Claude Code's isEnvTruthy.
const isTruthy = (value: string | undefined): boolean =>
  value !== undefined && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());

const row = (
  id: ProviderSettingRowId,
  source: Source,
  extra: Partial<Omit<ProviderSettingRow, "id" | "source">> = {},
): ProviderSettingRow => ({ id, source, editable: false, ...extra });

const providerDefault = (id: ProviderSettingRowId, editable = false) =>
  row(id, "providerDefault", { editable });

const notExposed = (id: ProviderSettingRowId) => row(id, "notExposed");

/** A row read from one key of the provider file. */
function fileRow(
  id: ProviderSettingRowId,
  path: ReadonlyArray<string>,
  file: FileSource | undefined,
): ProviderSettingRow {
  if (file === undefined || file.state.status === "missing") return providerDefault(id);
  const key = path.join(".");
  if (file.state.status === "unreadable") {
    return row(id, "providerFile", {
      key,
      sourcePath: file.path,
      unreadable: true,
    });
  }
  const content = isRecord(file.state.content) ? file.state.content : {};
  const raw = lookup(content, path);
  if (raw === undefined || raw === null) return providerDefault(id);
  const value = displayValue(raw);
  return row(id, "providerFile", {
    key,
    sourcePath: file.path,
    ...(value === undefined ? { unreadable: true as const } : { value }),
  });
}

interface ReadEnv {
  /** Absent when the variable is set but its value is withheld (`hidden`). */
  readonly value?: string;
  readonly hidden?: true;
  readonly source: "providerFile" | "appSetting" | "hostEnv";
  readonly key: string;
}

/**
 * A whitelisted variable of the instance; the last one of a name wins, as in the merge. A sensitive
 * variable or a secret reference is set but withheld: the lookup stops there and never reads the host.
 */
const instanceEnvValue = (
  environment: ProviderInstanceEnvironment | undefined,
  name: string,
): { readonly value?: string; readonly hidden?: true } | undefined => {
  if (!COMPACTION_ENV_NAMES.includes(name)) return undefined;
  const matches = (environment ?? []).filter((variable) => variable.name === name);
  const last = matches[matches.length - 1];
  if (last === undefined) return undefined;
  return last.sensitive || typeof last.value !== "string"
    ? { hidden: true }
    : { value: last.value };
};

function claudeAutoCompaction(
  input: ProviderEffectiveSettingsInput,
  appConfig: Content,
): ProviderSettingRow {
  const id = "autoCompaction";
  const { file } = input;
  const content =
    file?.state.status === "read" && isRecord(file.state.content) ? file.state.content : {};
  const filePath = file === undefined ? {} : { sourcePath: file.path };

  // The file's env block comes before the process environment, as in ClaudeAdapterV2.readSettingsSnapshot,
  // and the instance's own variables win over the host's in that environment (mergeProviderInstanceEnvironment).
  const readEnv = (name: string): ReadEnv | undefined => {
    const fromFile = lookup(content, ["env", name]);
    if (typeof fromFile === "string")
      return { value: fromFile, source: "providerFile", key: `env.${name}` };
    const fromInstance = instanceEnvValue(input.instanceEnvironment, name);
    if (fromInstance !== undefined) return { ...fromInstance, source: "appSetting", key: name };
    const fromHost = input.hostEnv[name];
    return fromHost === undefined ? undefined : { value: fromHost, source: "hostEnv", key: name };
  };
  const located = (found: Pick<ReadEnv, "source" | "key">, extra: Partial<ProviderSettingRow>) =>
    row(id, found.source, {
      key: found.key,
      ...(found.source === "providerFile" ? filePath : {}),
      // An instance variable is changed in the instance's environment, not in this view.
      editable: found.source !== "appSetting",
      ...extra,
    });

  // Set in the instance's environment, value withheld: it cannot be told whether it turns compaction off.
  const hiddenRow = (key: string) =>
    row(id, "appSetting", { key, sensitive: true, editable: false });

  // A visible signal that turns compaction off decides first; a hidden variable only
  // shows as withheld when nothing visible already decides.
  let hiddenKey: string | undefined;
  for (const name of ["DISABLE_COMPACT", "DISABLE_AUTO_COMPACT"]) {
    const found = readEnv(name);
    if (found?.hidden) {
      hiddenKey ??= found.key;
    } else if (found?.value !== undefined && isTruthy(found.value)) {
      return located(found, { disabled: true, editable: false });
    }
  }
  if (content["autoCompactEnabled"] === false) {
    return located(
      { source: "providerFile", key: "autoCompactEnabled" },
      { disabled: true, editable: false },
    );
  }
  if (hiddenKey !== undefined) return hiddenRow(hiddenKey);
  const app = appConfig["autoCompactWindow"];
  if (typeof app === "string" && app !== "") {
    return row(id, "appSetting", { key: "autoCompactWindow", value: app, editable: true });
  }
  const fromEnv = readEnv("CLAUDE_CODE_AUTO_COMPACT_WINDOW");
  if (fromEnv?.hidden) return hiddenRow(fromEnv.key);
  const envWindow = fromEnv?.value === undefined ? undefined : validWindow(Number(fromEnv.value));
  if (fromEnv !== undefined && envWindow !== undefined)
    return located(fromEnv, { value: envWindow });

  if (file?.state.status === "unreadable") {
    return row(id, "providerFile", {
      key: "autoCompactWindow",
      sourcePath: file.path,
      unreadable: true,
      editable: true,
    });
  }
  // The adapter strips the [1m] suffix before the SDK looks the model up in modelSettings.
  const model =
    typeof content["model"] === "string" ? content["model"].replace(/\[1m\]$/i, "") : undefined;
  const modelWindow =
    model === undefined
      ? undefined
      : lookup(content, ["modelSettings", model, "autoCompactWindow"]);
  if (modelWindow === "auto") return providerDefault(id, true);
  const keyed = [
    ...(model !== undefined
      ? [{ key: `modelSettings.${model}.autoCompactWindow`, raw: modelWindow }]
      : []),
    { key: "autoCompactWindow", raw: content["autoCompactWindow"] },
  ];
  for (const { key, raw } of keyed) {
    const value = validWindow(raw);
    if (value !== undefined) return located({ source: "providerFile", key }, { value });
  }
  return providerDefault(id, true);
}

const claudeRows = (input: ProviderEffectiveSettingsInput, appConfig: Content) => [
  fileRow("model", ["model"], input.file),
  fileRow("reasoningEffort", ["effortLevel"], input.file),
  providerDefault("contextWindow"),
  claudeAutoCompaction(input, appConfig),
  fileRow("permissionMode", ["permissions", "defaultMode"], input.file),
];

const codexRows = (input: ProviderEffectiveSettingsInput) => [
  fileRow("model", ["model"], input.file),
  fileRow("reasoningEffort", ["model_reasoning_effort"], input.file),
  fileRow("contextWindow", ["model_context_window"], input.file),
  fileRow("autoCompaction", ["model_auto_compact_token_limit"], input.file),
  fileRow("permissionMode", ["approval_policy"], input.file),
  fileRow("sandboxMode", ["sandbox_mode"], input.file),
];

const notExposedRows = () =>
  (["model", "reasoningEffort", "contextWindow", "autoCompaction", "permissionMode"] as const).map(
    notExposed,
  );

/** The app settings each driver's instance config has, in display order, keyed by driver kind. */
const APP_ROWS: Readonly<Record<string, ReadonlyArray<ProviderSettingRowId>>> = {
  claudeAgent: ["idleCompaction", "launchArgs", "binaryPath"],
  codex: ["binaryPath", "launchArgs"],
  kiro: ["binaryPath"],
  cursor: [],
  opencode: ["binaryPath"],
  pi: ["binaryPath", "launchArgs"],
};

/** The instance's own idle compaction mode, or undefined when it is unset or "default". */
const instanceIdleCompaction = (config: Content): string | undefined => {
  const raw = config["idleCompaction"];
  return typeof raw === "string" && IDLE_COMPACTION_MODES.includes(raw) ? raw : undefined;
};

function appRow(
  id: ProviderSettingRowId,
  config: Content,
  appIdleCompaction: ProviderEffectiveSettingsInput["appIdleCompaction"],
): ProviderSettingRow {
  if (id === "idleCompaction") {
    return row(id, "appSetting", {
      key: id,
      value: instanceIdleCompaction(config) ?? globalIdleCompaction(appIdleCompaction),
      editable: true,
    });
  }
  const raw = config[id];
  if (typeof raw !== "string" || raw === "") {
    return row(id, "providerDefault", { key: id, editable: true });
  }
  // Launch arguments can embed credentials; the client already holds them in its settings payload.
  return row(id, "appSetting", {
    key: id,
    ...(id === "launchArgs" ? {} : { value: raw }),
    editable: true,
  });
}

const FILE_SOURCES: ReadonlyArray<Source> = ["providerFile", "hostEnv", "appSetting"];

export function resolveProviderEffectiveSettings(
  input: ProviderEffectiveSettingsInput,
): ProviderEffectiveSettings {
  const appConfig = isRecord(input.appConfig) ? input.appConfig : {};
  const driverRows =
    input.driver === "claudeAgent"
      ? claudeRows(input, appConfig)
      : input.driver === "codex"
        ? codexRows(input)
        : notExposedRows();
  const rows = [
    ...driverRows,
    ...(APP_ROWS[input.driver] ?? []).map((id) => appRow(id, appConfig, input.appIdleCompaction)),
  ].map((candidate) => (input.canEdit ? candidate : { ...candidate, editable: false }));

  const unreadableFiles =
    input.file?.state.status === "unreadable"
      ? [{ path: input.file.path, reason: input.file.state.reason }]
      : [];
  return {
    driver: input.driver,
    rows,
    unreadableFiles,
    nothingConfigured:
      unreadableFiles.length === 0 &&
      !rows.some(
        (candidate) =>
          FILE_SOURCES.includes(candidate.source) &&
          // An idle mode that only follows the app-wide setting is not configured on this instance.
          !(candidate.id === "idleCompaction" && instanceIdleCompaction(appConfig) === undefined),
      ),
    limitedPermissions: !input.canEdit,
  };
}
