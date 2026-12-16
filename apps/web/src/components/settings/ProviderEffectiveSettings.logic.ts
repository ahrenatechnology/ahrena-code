import type {
  ProviderDriverKind,
  ProviderEffectiveSettings,
  ProviderInstanceId,
  ProviderSettingRowId,
} from "@t3tools/contracts";

import { isValidCompactionDraft } from "./ProviderEffectiveSettingsSheet.logic";
import type {
  ProviderEffectiveSettingsView,
  RowEdit,
  UnreachableReason,
} from "./ProviderEffectiveSettingsSheet";

/** What a read hands the state: the settings, or the closed reason the environment could not be reached. */
export type ReadOutcome =
  | { readonly _tag: "Read"; readonly settings: ProviderEffectiveSettings }
  | { readonly _tag: "Unreachable"; readonly reason: UnreachableReason };

export interface SheetTarget {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly providerLabel: string;
}

export type ReadState =
  | { readonly kind: "loading" }
  | { readonly kind: "unreachable"; readonly reason: UnreachableReason }
  | {
      readonly kind: "ready";
      readonly settings: ProviderEffectiveSettings;
      readonly readAt: number;
      readonly refreshing: boolean;
      /** A later read failed: the values stay, marked outdated. */
      readonly stale: boolean;
    };

export type EditPhase = "editing" | "invalid" | "saving" | "failed";

export interface EditState {
  readonly rowId: ProviderSettingRowId;
  readonly draft: string;
  readonly phase: EditPhase;
}

export interface SheetState {
  /** The last target stays after a close, so the sheet can finish its exit. */
  readonly target: SheetTarget | null;
  readonly open: boolean;
  readonly read: ReadState;
  readonly edit: EditState | undefined;
  readonly savedRowId: ProviderSettingRowId | undefined;
}

export const CLOSED_SHEET: SheetState = {
  target: null,
  open: false,
  read: { kind: "loading" },
  edit: undefined,
  savedRowId: undefined,
};

export type SheetAction =
  | { readonly type: "opened"; readonly target: SheetTarget }
  | { readonly type: "closed" }
  | { readonly type: "readStarted" }
  | { readonly type: "readFinished"; readonly outcome: ReadOutcome; readonly at: number }
  | { readonly type: "editStarted"; readonly rowId: ProviderSettingRowId; readonly draft: string }
  | { readonly type: "draftChanged"; readonly draft: string }
  | { readonly type: "editCancelled" }
  | { readonly type: "saveStarted" }
  | { readonly type: "saveSucceeded" }
  | { readonly type: "saveFailed" };

function draftPhase(rowId: ProviderSettingRowId, draft: string): EditPhase {
  return rowId === "autoCompaction" && !isValidCompactionDraft(draft) ? "invalid" : "editing";
}

function withEdit(state: SheetState, edit: EditState | undefined): SheetState {
  return { ...state, edit };
}

function finishRead(state: SheetState, outcome: ReadOutcome, at: number): SheetState {
  if (outcome._tag === "Read") {
    return {
      ...state,
      read: {
        kind: "ready",
        settings: outcome.settings,
        readAt: at,
        refreshing: false,
        stale: false,
      },
    };
  }
  if (state.read.kind === "ready") {
    return { ...state, read: { ...state.read, refreshing: false, stale: true } };
  }
  return { ...state, read: { kind: "unreachable", reason: outcome.reason } };
}

function editAction(state: SheetState, action: SheetAction): SheetState {
  const edit = state.edit;
  switch (action.type) {
    case "editStarted":
      if (edit !== undefined || state.read.kind !== "ready") return state;
      return {
        ...state,
        savedRowId: undefined,
        edit: {
          rowId: action.rowId,
          draft: action.draft,
          phase: draftPhase(action.rowId, action.draft),
        },
      };
    case "draftChanged":
      if (edit === undefined || edit.phase === "saving") return state;
      return withEdit(state, {
        ...edit,
        draft: action.draft,
        phase: draftPhase(edit.rowId, action.draft),
      });
    case "editCancelled":
      return edit === undefined || edit.phase === "saving" ? state : withEdit(state, undefined);
    case "saveStarted":
      if (edit === undefined || (edit.phase !== "editing" && edit.phase !== "failed")) return state;
      return withEdit(state, { ...edit, phase: "saving" });
    case "saveSucceeded":
      if (edit?.phase !== "saving") return state;
      return { ...state, edit: undefined, savedRowId: edit.rowId };
    case "saveFailed":
      if (edit?.phase !== "saving") return state;
      return withEdit(state, { ...edit, phase: "failed" });
    default:
      return state;
  }
}

export function sheetReducer(state: SheetState, action: SheetAction): SheetState {
  switch (action.type) {
    case "opened":
      return { ...CLOSED_SHEET, target: action.target, open: true };
    case "closed":
      return { ...state, open: false, edit: undefined, savedRowId: undefined };
    case "readStarted":
      if (!state.open) return state;
      return {
        ...state,
        read:
          state.read.kind === "ready" ? { ...state.read, refreshing: true } : { kind: "loading" },
      };
    case "readFinished":
      return state.open ? finishRead(state, action.outcome, action.at) : state;
    default:
      return editAction(state, action);
  }
}

interface SheetEpochs {
  readonly newSession: () => number;
  readonly newRead: () => number;
  readonly session: () => number;
  readonly isSession: (token: number) => boolean;
  readonly isRead: (token: number) => boolean;
}

/**
 * Tokens that tell an answer whether what it was asked for is still current. A save is tied to the
 * session (an open or a close), so a refresh while it is in flight cannot leave the row saving; a
 * read is tied to the latest read, so an older answer never overwrites a newer one.
 */
function createSheetEpochs(): SheetEpochs {
  let session = 0;
  let read = 0;
  return {
    /** An open or a close: every read and save in flight is dropped. */
    newSession: () => {
      session += 1;
      read += 1;
      return session;
    },
    /** A read, started by a refresh or after a save; the session and any save in flight stay. */
    newRead: () => {
      read += 1;
      return read;
    },
    session: () => session,
    isSession: (token) => token === session,
    isRead: (token) => token === read,
  };
}

const NOT_CONNECTED: ReadOutcome = { _tag: "Unreachable", reason: "failed" };

/** What a read needs from outside: the call to await and the clock that stamps its answer. */
export interface ReadSource {
  readonly read: (instanceId: ProviderInstanceId) => Promise<ReadOutcome>;
  readonly now: () => number;
}

/** The open, refresh, close and save transitions, each dropping the answers it has outdated. */
export interface SheetFlow {
  readonly open: (target: SheetTarget, source: ReadSource) => void;
  /** Opens the sheet on an environment that is not connected: no read is made. */
  readonly openDisconnected: (target: SheetTarget, now: () => number) => void;
  readonly refresh: (instanceId: ProviderInstanceId, source: ReadSource) => void;
  readonly close: () => void;
  /** `perform` resolves `true` only when the app setting was stored. */
  readonly save: (
    instanceId: ProviderInstanceId,
    perform: () => Promise<boolean>,
    source: ReadSource,
  ) => void;
}

export function createSheetFlow(dispatch: (action: SheetAction) => void): SheetFlow {
  const epochs = createSheetEpochs();
  const startRead = (instanceId: ProviderInstanceId, current: number, source: ReadSource) => {
    const finish = (outcome: ReadOutcome) => {
      if (epochs.isRead(current)) dispatch({ type: "readFinished", outcome, at: source.now() });
    };
    void source
      .read(instanceId)
      .then(finish, (error: unknown) =>
        finish({ _tag: "Unreachable", reason: readFailureReason(error) }),
      );
  };
  const refresh = (instanceId: ProviderInstanceId, source: ReadSource) => {
    dispatch({ type: "readStarted" });
    startRead(instanceId, epochs.newRead(), source);
  };
  return {
    open: (target, source) => {
      epochs.newSession();
      dispatch({ type: "opened", target });
      startRead(target.instanceId, epochs.newRead(), source);
    },
    openDisconnected: (target, now) => {
      epochs.newSession();
      dispatch({ type: "opened", target });
      dispatch({ type: "readFinished", outcome: NOT_CONNECTED, at: now() });
    },
    refresh,
    close: () => {
      epochs.newSession();
      dispatch({ type: "closed" });
    },
    save: (instanceId, perform, source) => {
      const current = epochs.session();
      const succeed = () => {
        if (!epochs.isSession(current)) return;
        dispatch({ type: "saveSucceeded" });
        refresh(instanceId, source);
      };
      const fail = () => {
        if (!epochs.isSession(current)) return;
        dispatch({ type: "saveFailed" });
      };
      dispatch({ type: "saveStarted" });
      void perform().then((stored) => (stored ? succeed() : fail()), fail);
    },
  };
}

/** The values the app itself stores on the instance; the one source the editor and the sheet both read. */
export interface AppValues {
  readonly autoCompactWindow: string;
  readonly idleCompaction: string;
  readonly launchArgs: string;
  readonly binaryPath: string;
}

function configString(config: unknown, key: string): string {
  if (typeof config !== "object" || config === null) return "";
  const value: unknown = Reflect.get(config, key);
  return typeof value === "string" ? value : "";
}

export function appValuesFromConfig(config: unknown): AppValues {
  return {
    autoCompactWindow: configString(config, "autoCompactWindow"),
    idleCompaction: configString(config, "idleCompaction"),
    launchArgs: configString(config, "launchArgs"),
    binaryPath: configString(config, "binaryPath"),
  };
}

const APP_CONFIG_KEYS = {
  autoCompaction: "autoCompactWindow",
  idleCompaction: "idleCompaction",
  launchArgs: "launchArgs",
  binaryPath: "binaryPath",
} as const satisfies Partial<Record<ProviderSettingRowId, keyof AppValues>>;

export type AppRowId = keyof typeof APP_CONFIG_KEYS;

export function isAppRowId(rowId: ProviderSettingRowId): rowId is AppRowId {
  return Object.hasOwn(APP_CONFIG_KEYS, rowId);
}

function stringField(error: unknown, field: string): string | undefined {
  const value = configString(error, field);
  return value === "" ? undefined : value;
}

/** Reads only the error's tag, name and code, so its text and any response it carries never travel on. */
export function readFailureReason(error: unknown): UnreachableReason {
  const tag = stringField(error, "_tag");
  const name = stringField(error, "name");
  if (tag === "TimeoutException" || tag === "TimeoutError" || name === "TimeoutError") {
    return "timeout";
  }
  if (tag === "EnvironmentAuthorizationError" || stringField(error, "code") === "ECONNREFUSED") {
    return "refused";
  }
  return "failed";
}

function isAppValueSet(rowId: AppRowId, value: string): boolean {
  return value !== "" && !(rowId === "idleCompaction" && value === "default");
}

/** A value the app stores wins over the last read of it, so a save shows before the next read. */
export function overlayAppValues(
  settings: ProviderEffectiveSettings,
  app: AppValues,
): ProviderEffectiveSettings {
  const rows = settings.rows.map((row) => {
    if (!isAppRowId(row.id) || row.id === "launchArgs") return row;
    const key = APP_CONFIG_KEYS[row.id];
    const value = app[key];
    if (!isAppValueSet(row.id, value)) return row;
    return { id: row.id, key, value, source: "appSetting" as const, editable: row.editable };
  });
  return { ...settings, rows };
}

export function configWithAppValue(
  config: unknown,
  rowId: AppRowId,
  value: string,
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> =
    typeof config === "object" && config !== null ? { ...config } : {};
  const key = APP_CONFIG_KEYS[rowId];
  const trimmed = value.trim();
  if (isAppValueSet(rowId, trimmed)) next[key] = trimmed;
  else delete next[key];
  return Object.keys(next).length > 0 ? next : undefined;
}

export function initialDraft(rowId: AppRowId, app: AppValues): string {
  const value = app[APP_CONFIG_KEYS[rowId]];
  return rowId === "idleCompaction" && value === "" ? "default" : value;
}

export interface ViewInput {
  readonly connected: boolean;
  readonly canEdit: boolean;
  readonly app: AppValues;
  readonly formatTime: (at: number) => string;
}

export function buildSheetView(state: SheetState, input: ViewInput): ProviderEffectiveSettingsView {
  const { read } = state;
  if (read.kind === "loading") return { status: "loading" };
  if (read.kind === "unreachable") return { status: "unreachable", reason: read.reason };
  const overlaid = overlayAppValues(read.settings, input.app);
  return {
    status: "ready",
    settings: input.canEdit ? overlaid : { ...overlaid, limitedPermissions: true },
    readAtLabel: input.formatTime(read.readAt),
    connectionLost: read.stale || !input.connected,
    refreshing: read.refreshing,
  };
}

/** While the connection is out, an open draft is held in the state and hidden, never sent. */
export function rowEditForView(state: SheetState, input: ViewInput): RowEdit | undefined {
  const { edit, read } = state;
  if (edit === undefined || read.kind !== "ready" || read.stale || !input.connected)
    return undefined;
  return {
    rowId: edit.rowId,
    draft: edit.draft,
    phase: edit.phase === "invalid" ? "editing" : edit.phase,
  };
}
