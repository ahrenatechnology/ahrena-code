import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderEffectiveSettings,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  providerEffectiveSettingsReader,
  providerEffectiveSettingsWriter,
} from "./providerEffectiveSettingsClient";

const environmentId = EnvironmentId.make("env-1");
const instanceId = ProviderInstanceId.make("claude");
const driver = ProviderDriverKind.make("claude");

const effective: ProviderEffectiveSettings = {
  driver,
  rows: [],
  unreadableFiles: [],
  nothingConfigured: true,
  limitedPermissions: false,
};

const SECRET_TEXT = "token=sk-live-123 at /home/someone/.claude/settings.json";

describe("providerEffectiveSettingsReader", () => {
  it("asks the environment for the instance and hands back what it read", async () => {
    const run = vi.fn().mockResolvedValue(AsyncResult.success(effective));
    const outcome = await providerEffectiveSettingsReader(environmentId, run, vi.fn())(instanceId);
    expect(run).toHaveBeenCalledWith({ environmentId, input: { instanceId } });
    expect(outcome).toEqual({ _tag: "Read", settings: effective });
  });

  it("maps a failure to a closed reason and reports only named fields", async () => {
    const error = Object.assign(new Error(SECRET_TEXT), {
      _tag: "TimeoutException",
      traceId: "trace-9",
    });
    const run = vi.fn().mockResolvedValue(AsyncResult.failure(Cause.fail(error)));
    const report = vi.fn();
    const outcome = await providerEffectiveSettingsReader(environmentId, run, report)(instanceId);
    expect(outcome).toEqual({ _tag: "Unreachable", reason: "timeout" });
    expect(report).toHaveBeenCalledWith({
      operation: "readProviderEffectiveSettings",
      errorTag: "TimeoutException",
      traceId: "trace-9",
    });
    expect(JSON.stringify(report.mock.calls)).not.toContain("sk-live");
    expect(JSON.stringify(outcome)).not.toContain("sk-live");
  });
});

function settingsWith(config: unknown): Pick<ServerSettings, "providerInstances"> {
  return { providerInstances: { [instanceId]: { driver, enabled: true, config } } };
}

describe("providerEffectiveSettingsWriter", () => {
  const request = {
    instanceId,
    driver: "claude",
    rowId: "autoCompaction",
    value: "350000",
  } as const;

  it("upserts the instance with the new value and keeps its other fields", async () => {
    const stored = {
      driver,
      enabled: true,
      config: { binaryPath: "/x", autoCompactWindow: "350000" },
    };
    const persist = vi
      .fn()
      .mockResolvedValue(AsyncResult.success({ providerInstances: { [instanceId]: stored } }));
    const settings = settingsWith({ binaryPath: "/x", autoCompactWindow: "300000" });
    const saved = await providerEffectiveSettingsWriter({ settings, persist, report: vi.fn() })(
      request,
    );
    expect(saved).toBe(true);
    expect(persist).toHaveBeenCalledWith({ operation: "upsert", instanceId, instance: stored }, {});
  });

  it("creates the instance entry when only the default exists", async () => {
    const persist = vi.fn().mockResolvedValue(AsyncResult.success({}));
    await providerEffectiveSettingsWriter({
      settings: { providerInstances: {} },
      persist,
      report: vi.fn(),
    })(request);
    expect(persist.mock.calls[0]?.[0]).toEqual({
      operation: "upsert",
      instanceId,
      instance: { driver, config: { autoCompactWindow: "350000" } },
    });
  });

  it("fails closed and logs named fields only when the save fails", async () => {
    const error = Object.assign(new Error(SECRET_TEXT), { _tag: "SettingsError", traceId: "t-1" });
    const persist = vi.fn().mockResolvedValue(AsyncResult.failure(Cause.fail(error)));
    const report = vi.fn();
    const saved = await providerEffectiveSettingsWriter({
      settings: settingsWith({}),
      persist,
      report,
    })(request);
    expect(saved).toBe(false);
    expect(report).toHaveBeenCalledWith({
      operation: "saveProviderSetting",
      rowId: "autoCompaction",
      errorTag: "SettingsError",
      traceId: "t-1",
    });
    expect(JSON.stringify(report.mock.calls)).not.toContain("sk-live");
    expect(JSON.stringify(report.mock.calls)).not.toContain("350000");
  });

  it("fails when an older server dropped the fields it was sent", async () => {
    const persist = vi
      .fn()
      .mockResolvedValue(AsyncResult.success({ providerInstances: { [instanceId]: { driver } } }));
    // `enabled` was sent with the instance and came back missing.
    const saved = await providerEffectiveSettingsWriter({
      settings: settingsWith({}),
      persist,
      report: vi.fn(),
    })(request);
    expect(saved).toBe(false);
  });

  it("fails without a report when the save was interrupted", async () => {
    const persist = vi.fn().mockResolvedValue(AsyncResult.failure(Cause.interrupt()));
    const report = vi.fn();
    const saved = await providerEffectiveSettingsWriter({
      settings: settingsWith({}),
      persist,
      report,
    })(request);
    expect(saved).toBe(false);
    expect(report).not.toHaveBeenCalled();
  });
});
