import type {
  ProviderDriverKind,
  ProviderEffectiveSettings,
  ProviderSettingRow,
  ProviderSettingRowId,
  ProviderSettingsFileFailure,
} from "@t3tools/contracts";

export type ProviderSettingsFileState =
  | { readonly status: "missing" }
  | { readonly status: "unreadable"; readonly reason: ProviderSettingsFileFailure }
  | { readonly status: "read"; readonly content: unknown };

export interface ProviderEffectiveSettingsInput {
  readonly driver: ProviderDriverKind;
  /** The decoded provider instance config. Only the whitelisted app settings are read from it. */
  readonly appConfig: Readonly<Record<string, unknown>>;
  /** The provider's user settings file, parsed by the caller; `path` is its display path. */
  readonly file?: { readonly path: string; readonly state: ProviderSettingsFileState };
  /** The host environment. Only the whitelisted variables are read from it. */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  readonly canEdit: boolean;
}

type Source = ProviderSettingRow["source"];
type FileSource = NonNullable<ProviderEffectiveSettingsInput["file"]>;
type Content = Readonly<Record<string, unknown>>;

const REDACTED = "<redacted>";
const SAFE_VALUE = /^[\w.:/[\]-]{1,100}$/;
const CREDENTIAL_LIKE =
  /^(?:(?:sk|pk|rk)[-_]|gh[pousr]_|xox[a-z]-|AKIA[0-9A-Z]{8,}|eyJ[\w-]{10,})/i;
const SENSITIVE_NAME = /key|token|secret|passw|credential|auth/i;
const ARG_TOKEN = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
const IDLE_COMPACTION_MODES = ["onReturn", "beforeCacheExpires", "off"];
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

function redactLaunchArgs(launchArgs: string): string {
  let redactNext = false;
  const out: string[] = [];
  for (const token of launchArgs.match(ARG_TOKEN) ?? []) {
    const equals = token.indexOf("=");
    const name = equals === -1 ? token : token.slice(0, equals);
    const isNamed = equals !== -1 || token.startsWith("-");
    if (redactNext && !token.startsWith("-")) {
      out.push(REDACTED);
    } else if (isNamed && SENSITIVE_NAME.test(name)) {
      out.push(equals === -1 ? token : `${name}=${REDACTED}`);
      redactNext = equals === -1;
      continue;
    } else {
      out.push(CREDENTIAL_LIKE.test(token) ? REDACTED : token);
    }
    redactNext = false;
  }
  return out.join(" ");
}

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
  editableByApp = false,
): ProviderSettingRow {
  if (file === undefined || file.state.status === "missing") {
    return providerDefault(id, editableByApp);
  }
  const key = path.join(".");
  if (file.state.status === "unreadable") {
    return row(id, "providerFile", {
      key,
      sourcePath: file.path,
      unreadable: true,
      editable: editableByApp,
    });
  }
  const content = isRecord(file.state.content) ? file.state.content : {};
  const raw = lookup(content, path);
  if (raw === undefined || raw === null) return providerDefault(id, editableByApp);
  const value = displayValue(raw);
  return row(id, "providerFile", {
    key,
    sourcePath: file.path,
    ...(value === undefined ? { unreadable: true as const } : { value }),
  });
}

interface ReadEnv {
  readonly value: string;
  readonly source: "providerFile" | "hostEnv";
  readonly key: string;
}

function claudeAutoCompaction(input: ProviderEffectiveSettingsInput): ProviderSettingRow {
  const id = "autoCompaction";
  const { file } = input;
  const content =
    file?.state.status === "read" && isRecord(file.state.content) ? file.state.content : {};
  const filePath = file === undefined ? {} : { sourcePath: file.path };

  // The file's env block comes before the host environment, as in ClaudeAdapterV2.readSettingsSnapshot.
  const readEnv = (name: string): ReadEnv | undefined => {
    const fromFile = lookup(content, ["env", name]);
    if (typeof fromFile === "string")
      return { value: fromFile, source: "providerFile", key: `env.${name}` };
    const fromHost = input.hostEnv[name];
    return fromHost === undefined ? undefined : { value: fromHost, source: "hostEnv", key: name };
  };
  const located = (found: Pick<ReadEnv, "source" | "key">, extra: Partial<ProviderSettingRow>) =>
    row(id, found.source, {
      key: found.key,
      ...(found.source === "providerFile" ? filePath : {}),
      editable: true,
      ...extra,
    });

  for (const name of ["DISABLE_COMPACT", "DISABLE_AUTO_COMPACT"]) {
    const found = readEnv(name);
    if (found !== undefined && isTruthy(found.value)) {
      return located(found, { disabled: true, editable: false });
    }
  }
  if (content["autoCompactEnabled"] === false) {
    return located(
      { source: "providerFile", key: "autoCompactEnabled" },
      { disabled: true, editable: false },
    );
  }
  const app = input.appConfig["autoCompactWindow"];
  if (typeof app === "string" && app !== "") {
    return row(id, "appSetting", { key: "autoCompactWindow", value: app, editable: true });
  }
  const fromEnv = readEnv("CLAUDE_CODE_AUTO_COMPACT_WINDOW");
  const envWindow = fromEnv === undefined ? undefined : validWindow(Number(fromEnv.value));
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
  const model = content["model"];
  const modelWindow =
    typeof model === "string"
      ? lookup(content, ["modelSettings", model, "autoCompactWindow"])
      : undefined;
  if (modelWindow === "auto") return providerDefault(id, true);
  const keyed = [
    ...(typeof model === "string"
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

const claudeRows = (input: ProviderEffectiveSettingsInput) => [
  fileRow("model", ["model"], input.file),
  fileRow("reasoningEffort", ["effortLevel"], input.file),
  providerDefault("contextWindow"),
  claudeAutoCompaction(input),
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

/** The app settings each driver's instance config has, in display order. */
const APP_ROWS: Readonly<Record<string, ReadonlyArray<ProviderSettingRowId>>> = {
  claude: ["idleCompaction", "launchArgs", "binaryPath"],
  codex: ["binaryPath", "launchArgs"],
  kiro: ["binaryPath"],
  cursor: [],
  opencode: ["binaryPath"],
  pi: ["binaryPath", "launchArgs"],
};

function appRow(id: ProviderSettingRowId, config: Content): ProviderSettingRow {
  const raw = config[id];
  const set =
    typeof raw === "string" &&
    raw !== "" &&
    (id !== "idleCompaction" || IDLE_COMPACTION_MODES.includes(raw));
  if (!set) return row(id, "providerDefault", { key: id, editable: true });
  return row(id, "appSetting", {
    key: id,
    value: id === "launchArgs" ? redactLaunchArgs(raw) : raw,
    editable: true,
  });
}

const FILE_SOURCES: ReadonlyArray<Source> = ["providerFile", "hostEnv", "appSetting"];

export function resolveProviderEffectiveSettings(
  input: ProviderEffectiveSettingsInput,
): ProviderEffectiveSettings {
  const driverRows =
    input.driver === "claude"
      ? claudeRows(input)
      : input.driver === "codex"
        ? codexRows(input)
        : notExposedRows();
  const rows = [
    ...driverRows,
    ...(APP_ROWS[input.driver] ?? []).map((id) => appRow(id, input.appConfig)),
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
      !rows.some((candidate) => FILE_SOURCES.includes(candidate.source)),
    limitedPermissions: !input.canEdit,
  };
}
