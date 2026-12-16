import { ClaudeSettings, type ProviderSettingRow } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  isValidCompactionDraft,
  rowAction,
  rowStatus,
  rowValue,
} from "./ProviderEffectiveSettingsSheet.logic";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

const appRow: ProviderSettingRow = {
  id: "autoCompaction",
  key: "autoCompactWindow",
  value: "300000",
  source: "appSetting",
  editable: true,
};
const fileRow: ProviderSettingRow = {
  id: "model",
  key: "model",
  value: "opus",
  source: "providerFile",
  sourcePath: "~/.claude/settings.json",
  editable: false,
};
const live = { limitedPermissions: false, connectionLost: false };

describe("compaction point draft", () => {
  it("accepts exactly what the contract accepts, so Salvar is never enabled for a value the server rejects", () => {
    for (const draft of [
      "",
      "100000",
      "300000",
      "1000000",
      "99999",
      "50000",
      "1000001",
      "3e5",
      "abc",
      "300.000",
    ]) {
      expect(isValidCompactionDraft(draft), draft).toBe(
        Option.isSome(decodeClaudeSettings({ autoCompactWindow: draft })),
      );
    }
  });
});

describe("row gate", () => {
  it("lets only an app-owned row be edited, and turns every edit off without permission or connection", () => {
    expect(rowAction(appRow, live, "")).toBe("edit");
    expect(rowAction(fileRow, live, "")).toBe("readOnly");
    expect(rowAction(appRow, { ...live, limitedPermissions: true }, "")).toBe("readOnly");
    expect(rowAction(appRow, { ...live, connectionLost: true }, "")).toBe("editDisabled");
    expect(rowAction(fileRow, { ...live, connectionLost: true }, "")).toBe("readOnly");
  });

  it("offers Definir for an editable row with no value", () => {
    const unset: ProviderSettingRow = {
      id: "launchArgs",
      key: "launchArgs",
      source: "appSetting",
      editable: true,
    };
    expect(rowAction(unset, live, "")).toBe("set");
    expect(rowAction(unset, live, "--chrome")).toBe("edit");
  });

  it("marks a stale read-only row outdated and an unreadable one not read", () => {
    const lost = { ...live, connectionLost: true };
    expect(rowStatus(fileRow, "readOnly", lost)).toBe("outdated");
    expect(rowStatus(fileRow, "readOnly", live)).toBe("readOnly");
    expect(rowStatus({ ...fileRow, unreadable: true }, "readOnly", lost)).toBe("notRead");
  });
});

describe("row value", () => {
  it("never carries the value of a sensitive row", () => {
    const sensitive: ProviderSettingRow = {
      ...fileRow,
      value: "fake-secret-value",
      sensitive: true,
    };
    expect(rowValue(sensitive, "")).toEqual({ kind: "hidden" });
  });

  it("says a row is not exposed, not read, or at its default instead of guessing", () => {
    expect(rowValue({ id: "model", source: "notExposed", editable: false }, "")).toEqual({
      kind: "notExposed",
    });
    expect(rowValue({ ...fileRow, unreadable: true }, "")).toEqual({ kind: "unreadable" });
    expect(rowValue({ id: "model", source: "providerDefault", editable: false }, "")).toEqual({
      kind: "providerDefault",
    });
  });

  it("reads launch arguments from the client value, never from the row", () => {
    const launch: ProviderSettingRow = {
      id: "launchArgs",
      key: "launchArgs",
      source: "appSetting",
      editable: true,
    };
    expect(rowValue(launch, "--chrome")).toEqual({ kind: "text", text: "--chrome" });
    expect(rowValue(launch, "")).toEqual({ kind: "none" });
  });

  it("reads token rows as numbers", () => {
    expect(rowValue(appRow, "")).toEqual({ kind: "tokens", amount: 300000, compact: false });
    expect(
      rowValue(
        { id: "contextWindow", value: "200000", source: "providerDefault", editable: false },
        "",
      ),
    ).toEqual({ kind: "tokens", amount: 200000, compact: true });
  });
});
