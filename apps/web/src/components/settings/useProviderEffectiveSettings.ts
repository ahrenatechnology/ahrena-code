import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { useReducer, useRef } from "react";

import {
  CLOSED_SHEET,
  buildSheetView,
  initialDraft,
  isAppRowId,
  readFailureReason,
  rowEditForView,
  sheetReducer,
  sheetTargetFor,
  type AppRowId,
  type AppValues,
  type ReadOutcome,
  type SheetTarget,
} from "./ProviderEffectiveSettings.logic";
import type { ProviderEffectiveSettingsSheetProps } from "./ProviderEffectiveSettingsSheet";

export interface SaveRequest {
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
  readonly rowId: AppRowId;
  /** Empty removes the app setting, so the value falls back to the file, variable or default. */
  readonly value: string;
}

/** The two functions the contract layer fills; the state only awaits them. */
export interface ProviderEffectiveSettingsDeps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
  /** The session holds both the settings-write and the providers-manage scopes. */
  readonly canEdit: boolean;
  readonly read: (instanceId: ProviderInstanceId) => Promise<ReadOutcome>;
  /** Resolves `true` only when the app setting was stored. */
  readonly save: (request: SaveRequest) => Promise<boolean>;
  readonly appValues: (instanceId: ProviderInstanceId) => AppValues;
  readonly formatTime: (at: number) => string;
  readonly now?: () => number;
}

export interface ProviderEffectiveSettingsController {
  readonly open: (target: Omit<SheetTarget, "environmentId">, opener: HTMLElement | null) => void;
  readonly sheet: ProviderEffectiveSettingsSheetProps | null;
}

const NOT_CONNECTED: ReadOutcome = { _tag: "Unreachable", reason: "failed" };

export function useProviderEffectiveSettings(
  deps: ProviderEffectiveSettingsDeps,
): ProviderEffectiveSettingsController {
  const [state, dispatch] = useReducer(sheetReducer, CLOSED_SHEET);
  const openerRef = useRef<HTMLElement | null>(null);
  // Bumped on every open, close and read, so an answer for a sheet or read that is gone is dropped.
  const epoch = useRef(0);
  const now = deps.now ?? Date.now;

  const startRead = (instanceId: ProviderInstanceId, current: number) => {
    const finish = (outcome: ReadOutcome) => {
      if (epoch.current === current) dispatch({ type: "readFinished", outcome, at: now() });
    };
    void deps
      .read(instanceId)
      .then(finish, (error: unknown) =>
        finish({ _tag: "Unreachable", reason: readFailureReason(error) }),
      );
  };

  const open: ProviderEffectiveSettingsController["open"] = (target, opener) => {
    openerRef.current = opener;
    epoch.current += 1;
    dispatch({ type: "opened", target: { ...target, environmentId: deps.environmentId } });
    if (deps.connected) startRead(target.instanceId, epoch.current);
    else dispatch({ type: "readFinished", outcome: NOT_CONNECTED, at: now() });
  };

  const target = sheetTargetFor(state, deps.environmentId);
  if (target === null) return { open, sheet: null };

  const app = deps.appValues(target.instanceId);
  const viewInput = {
    connected: deps.connected,
    canEdit: deps.canEdit,
    app,
    formatTime: deps.formatTime,
  };

  const settle = (stored: boolean, current: number) => {
    if (epoch.current !== current) return;
    dispatch({ type: stored ? "saveSucceeded" : "saveFailed" });
    if (stored) {
      epoch.current += 1;
      dispatch({ type: "readStarted" });
      startRead(target.instanceId, epoch.current);
    }
  };
  const send = (rowId: AppRowId, value: string) => {
    const current = epoch.current;
    dispatch({ type: "saveStarted" });
    void deps.save({ instanceId: target.instanceId, driver: target.driver, rowId, value }).then(
      (stored) => settle(stored, current),
      () => settle(false, current),
    );
  };
  const canSend = deps.canEdit && deps.connected;

  const sheet: ProviderEffectiveSettingsSheetProps = {
    open: state.open,
    onOpenChange: (next) => {
      if (next) return;
      epoch.current += 1;
      dispatch({ type: "closed" });
    },
    driver: target.driver,
    providerLabel: target.providerLabel,
    environmentLabel: deps.environmentLabel,
    view: buildSheetView(state, viewInput),
    launchArgsValue: app.launchArgs,
    edit: rowEditForView(state, viewInput),
    savedRowId: state.savedRowId,
    returnFocusTo: openerRef,
    onRefresh: () => {
      epoch.current += 1;
      dispatch({ type: "readStarted" });
      startRead(target.instanceId, epoch.current);
    },
    onEdit: (rowId) => {
      if (isAppRowId(rowId) && canSend) {
        dispatch({ type: "editStarted", rowId, draft: initialDraft(rowId, app) });
      }
    },
    onDraftChange: (draft) => dispatch({ type: "draftChanged", draft }),
    onCancelEdit: () => dispatch({ type: "editCancelled" }),
    onSave: () => {
      const edit = state.edit;
      const sendable = edit?.phase === "editing" || edit?.phase === "failed";
      if (canSend && edit !== undefined && sendable && isAppRowId(edit.rowId)) {
        send(edit.rowId, edit.draft);
      }
    },
    onRestoreDefault: () => {
      const edit = state.edit;
      if (!canSend || edit === undefined || edit.phase === "saving" || !isAppRowId(edit.rowId)) {
        return;
      }
      dispatch({ type: "draftChanged", draft: "" });
      send(edit.rowId, "");
    },
  };
  return { open, sheet };
}
