import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetCreateUrlResult, AttachmentCreateUploadUrlResult } from "./assets.ts";
import { AuthSettingsWriteScope } from "./auth.ts";
import { CLIENT_GUARDED_RPC_SCOPES } from "./clientRpcPermissions.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

describe("WebSocket RPC contracts", () => {
  it("only accepts asset and upload URLs on their own server routes", () => {
    const decodeAsset = Schema.decodeUnknownExit(AssetCreateUrlResult);
    const decodeUpload = Schema.decodeUnknownExit(AttachmentCreateUploadUrlResult);
    const expiresAt = 10_000;

    expect(
      Exit.isSuccess(
        decodeAsset({ relativeUrl: "/api/assets/token.sig/my%20file.png", expiresAt }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeUpload({
          relativeUrl: "/api/attachments/upload/token.sig",
          expiresAt,
          attachmentId: "attachment",
        }),
      ),
    ).toBe(true);

    for (const relativeUrl of [
      "data:text/plain,hello",
      "file:///tmp/document",
      "https://other.example/document",
      "//other.example/document",
      "/api/assets/token/../../../other",
    ]) {
      expect(Exit.isFailure(decodeAsset({ relativeUrl, expiresAt }))).toBe(true);
      expect(
        Exit.isFailure(decodeUpload({ relativeUrl, expiresAt, attachmentId: "attachment" })),
      ).toBe(true);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });
});

describe("owned memory RPC contracts", () => {
  it("#696 accepts explicit and legacy memory modes and rejects inconsistent input and status", () => {
    const rpc = WsRpcGroup.requests.get(WS_METHODS.serverSetOwnedMemoryEnabled);
    if (!rpc) throw new Error("Missing memory settings RPC");
    const decode = Schema.decodeUnknownSync(rpc.payloadSchema);
    const status = Schema.decodeUnknownSync(rpc.successSchema);
    const details = { state: "unavailable", restartCount: 0, reason: null };
    for (const value of [
      { enabled: true },
      { enabled: false },
      { enabled: true, mode: "protected" },
      { enabled: true, mode: "shared" },
      { enabled: false, mode: "disabled" },
    ]) {
      expect(decode(value)).toEqual(value);
      expect(status({ ...details, ...value })).toEqual({ ...details, ...value });
    }
    for (const value of [
      { enabled: true, mode: "disabled" },
      { enabled: false, mode: "protected" },
      { enabled: false, mode: "shared" },
      { enabled: true, mode: "unknown" },
      { mode: "shared" },
    ]) {
      expect(() => decode(value)).toThrow();
      expect(() => status({ ...details, ...value })).toThrow();
    }
  });

  it("#696 keeps sharing out of generic settings patches", () => {
    const rpc = WsRpcGroup.requests.get(WS_METHODS.serverUpdateSettings);
    if (!rpc) throw new Error("Missing settings RPC");
    const decode = Schema.decodeUnknownSync(rpc.payloadSchema);
    expect(
      decode({
        patch: { ownedMemoryMode: "shared", ownedMemory: { enabled: true, mode: "shared" } },
      }),
    ).toEqual({ patch: {} });
  });

  it("#430/AC-6 guards both owned memory mutations with settings write access", () => {
    expect(CLIENT_GUARDED_RPC_SCOPES).toMatchObject({
      [WS_METHODS.serverSetOwnedMemoryEnabled]: AuthSettingsWriteScope,
      [WS_METHODS.serverRestartOwnedMemory]: AuthSettingsWriteScope,
    });
  });

  it.each([
    ["server.getOwnedMemoryStatus", {}],
    ["server.setOwnedMemoryEnabled", { enabled: false }],
    ["server.restartOwnedMemory", {}],
  ] as const)(
    "#430/AC-6 %s accepts its public input and emits only public status",
    (name, payload) => {
      const rpc = WsRpcGroup.requests.get(name);
      if (!rpc) throw new Error(`Missing RPC ${name}`);
      const decode = Schema.decodeUnknownSync(rpc.payloadSchema);
      expect(decode(payload)).toEqual(payload);
      if ("enabled" in payload) {
        expect(() => decode({ enabled: "false" })).toThrow();
        expect(() => decode({})).toThrow();
      }
      const status = {
        enabled: true,
        state: "unavailable",
        restartCount: 2,
        reason: "start_failed",
      };
      const encode = Schema.encodeUnknownSync(rpc.successSchema);
      expect(
        encode({ ...status, token: "private", directory: "/private", instanceId: "internal" }),
      ).toEqual(status);
      expect(() => encode({ ...status, reason: "private runtime message" })).toThrow();
    },
  );

  it("#1230/AC-5 decodes status with or without restart history and emits only time and cause", () => {
    const rpc = WsRpcGroup.requests.get(WS_METHODS.serverGetOwnedMemoryStatus);
    if (!rpc) throw new Error("Missing memory status RPC");
    const decode = Schema.decodeUnknownSync(rpc.successSchema);
    const encode = Schema.encodeUnknownSync(rpc.successSchema);
    const status = { enabled: true, state: "ready", restartCount: 1, reason: null };
    const entry = { at: "2026-12-30T12:00:00.000Z", cause: "process_exited" };
    expect(decode(status)).toEqual(status);
    for (const cause of ["process_exited", "start_failed", "restart_limit"]) {
      const value = { ...status, restartHistory: [{ ...entry, cause }] };
      expect(decode(value)).toEqual(value);
    }
    expect(() =>
      decode({ ...status, restartHistory: [{ ...entry, cause: "exit code 137" }] }),
    ).toThrow();
    expect(
      encode({
        ...status,
        restartHistory: [
          { ...entry, path: "/private", pid: 42, port: 8123, token: "secret", output: "trace" },
        ],
      }),
    ).toEqual({ ...status, restartHistory: [entry] });
  });
});

describe("owned memory management", () => {
  const scope = { kind: "project", projectId: "test" };
  const rpc = WsRpcGroup.requests.get("server.manageOwnedMemory");
  if (!rpc) throw new Error("Missing memory management RPC");
  const decode = Schema.decodeExit(rpc.payloadSchema);
  function accepts(action: unknown) {
    return Exit.isSuccess(decode({ scope, action }));
  }
  it("#776/AC-1 bounds search and rejects generic forwarding", () => {
    expect(accepts({ kind: "search", query: "test" })).toBe(true);
    expect(accepts({ kind: "search", query: "x".repeat(257) })).toBe(false);
    expect(accepts({ kind: "tool", name: "memory_status" })).toBe(false);
  });
  it("#776/AC-1 and #776/AC-3 bound project history and review actions", () => {
    const path = "notes/example.md";
    expect(accepts({ kind: "history", path, query: "old" })).toBe(true);
    expect(accepts({ kind: "history", path, query: "x".repeat(257) })).toBe(false);
    expect(accepts({ kind: "propose", path, body: "candidate" })).toBe(true);
    expect(accepts({ kind: "propose", path, body: "x".repeat(8001) })).toBe(false);
    expect(accepts({ kind: "review", decision: "accept" })).toBe(false);
    expect(
      accepts({
        kind: "review",
        decision: "reject",
        revision: "12345678-1234-4234-8234-123456789012",
      }),
    ).toBe(true);
  });
  it("#1032/AC-4 #1032/AC-6 names a memory layer on requests and results, and keeps older shapes", () => {
    const path = "notes/example.md";
    const revision = "12345678-1234-4234-8234-123456789012";
    for (const layer of ["global", "project"])
      for (const action of [
        { kind: "pages", layer },
        { kind: "overview", layer },
        { kind: "search", query: "test", layer },
        { kind: "page", path, layer },
        { kind: "create", path, body: "text", layer },
        { kind: "edit", path, body: "text", revision, layer },
        { kind: "delete", path, revision, confirmed: true, layer },
      ])
        expect(accepts(action), JSON.stringify(action)).toBe(true);
    expect(accepts({ kind: "search", query: "test", layer: "agent" })).toBe(false);
    expect(accepts({ kind: "search", query: "test" })).toBe(true);
    const result = Schema.decodeExit(rpc.successSchema);
    const hit = { path, title: "Example", revision };
    expect(
      Exit.isSuccess(result({ status: "hits", hits: [{ ...hit, layer: "global" }, hit] })),
    ).toBe(true);
    expect(Exit.isSuccess(result({ status: "hits", hits: [{ ...hit, layer: "agent" }] }))).toBe(
      false,
    );
    expect(Exit.isSuccess(result({ status: "saved", path, revision, layer: "project" }))).toBe(
      true,
    );
  });
  it("#776/AC-2 requires management access", () => {
    expect(CLIENT_GUARDED_RPC_SCOPES).toMatchObject({
      "server.manageOwnedMemory": AuthSettingsWriteScope,
    });
  });
  it("#776/AC-3 requires confirmation and revision and rejects traversal", () => {
    const path = "notes/test.md";
    const revision = "12345678-1234-4234-8234-123456789012";
    expect(accepts({ kind: "delete", path, revision, confirmed: true })).toBe(true);
    expect(accepts({ kind: "delete", path, revision })).toBe(false);
    expect(accepts({ kind: "edit", path, body: "test" })).toBe(false);
    expect(accepts({ kind: "create", path: "notes/../test.md", body: "test" })).toBe(false);
  });
});

it("#795/AC-1 guards memory preferences and rejects invalid retention and dedup", () => {
  const rpc = WsRpcGroup.requests.get("server.setOwnedMemoryPreferences");
  if (!rpc) throw new Error("Missing settings RPC");
  const decode = Schema.decodeUnknownSync(rpc.payloadSchema);
  const preferences = {
    localEmbeddings: false,
    semanticDedup: false,
    coldCompression: true,
    observationRetentionDays: null,
    maintenance: "manual",
  };
  expect(decode({ preferences })).toEqual({ preferences });
  for (const patch of [
    { semanticDedup: true },
    { observationRetentionDays: 0 },
    { observationRetentionDays: 1.5 },
    { maintenance: "hourly" },
  ]) {
    expect(() => decode({ preferences: { ...preferences, ...patch } })).toThrow();
  }
  expect(CLIENT_GUARDED_RPC_SCOPES).toMatchObject({
    "server.getOwnedMemoryPreferences": AuthSettingsWriteScope,
    "server.setOwnedMemoryPreferences": AuthSettingsWriteScope,
  });
});
it("#795/AC-2 distinguishes rollback from applied and unavailable", () => {
  const rpc = WsRpcGroup.requests.get("server.setOwnedMemoryPreferences");
  if (!rpc) throw new Error("Missing settings RPC");
  const decode = Schema.decodeUnknownSync(rpc.successSchema);
  for (const status of ["rolled_back", "applied"]) expect(decode({ status })).toEqual({ status });
  expect(() => decode({ status: "unavailable" })).toThrow();
  const failure = { status: "unavailable", correlationId: "12345678-1234-4234-8234-123456789012" };
  expect(decode({ ...failure, error: "private" })).toEqual(failure);
  expect(() => decode({ status: "confirmation_required" })).toThrow();
});

it("#795/AC-1 advertises blocked retention changes and issues no client challenge", () => {
  const get = WsRpcGroup.requests.get("server.getOwnedMemoryPreferences");
  const set = WsRpcGroup.requests.get("server.setOwnedMemoryPreferences");
  if (!get || !set) throw new Error("Missing settings RPC");
  const preferences = {
    localEmbeddings: false,
    semanticDedup: false,
    coldCompression: true,
    observationRetentionDays: null,
    maintenance: "daily",
  };
  const settings = {
    status: "available",
    preferences,
    localModelInstalled: false,
    supportsColdCompression: true,
    canEnableObservationRetention: false,
  };
  const decodeSettings = Schema.decodeSync(get.successSchema);
  const decodeResult = Schema.decodeSync(set.successSchema);
  const decodeInput = Schema.decodeSync(set.payloadSchema);
  expect(decodeSettings(settings)).toEqual(settings);
  const challenge = "a".repeat(43);
  expect(() => decodeResult({ status: "confirmation_required", challenge })).toThrow();
  expect(decodeInput({ preferences, challenge })).toEqual({
    preferences,
  });
});

it("#1097/AC-5 declares status, install, cancel and remove of the local embedding model", () => {
  const status = {
    model: "all-MiniLM-L6-v2",
    state: "missing",
    size: 91_335_235,
    downloaded: 0,
    failure: { reason: "cancelled", correlationId: "12345678-1234-4234-8234-123456789012" },
  };
  for (const method of [
    "server.getOwnedMemoryEmbeddingModel",
    "server.installOwnedMemoryEmbeddingModel",
    "server.cancelOwnedMemoryEmbeddingModelInstall",
    "server.removeOwnedMemoryEmbeddingModel",
  ]) {
    const rpc = WsRpcGroup.requests.get(method);
    if (!rpc) throw new Error(`Missing ${method}`);
    const decodePayload = Schema.decodeUnknownExit(rpc.payloadSchema);
    const decode = Schema.decodeUnknownExit(rpc.successSchema);
    expect(decodePayload({})).toEqual(Exit.succeed({}));
    expect(decode(status)).toEqual(Exit.succeed(status));
    expect(decode({ ...status, failure: { ...status.failure, detail: "private" } })).toEqual(
      Exit.succeed(status),
    );
    expect(
      Exit.isFailure(decode({ ...status, failure: { reason: "timeout", correlationId: "x" } })),
    ).toBe(true);
  }
  expect(CLIENT_GUARDED_RPC_SCOPES).toMatchObject({
    "server.installOwnedMemoryEmbeddingModel": AuthSettingsWriteScope,
    "server.cancelOwnedMemoryEmbeddingModelInstall": AuthSettingsWriteScope,
    "server.removeOwnedMemoryEmbeddingModel": AuthSettingsWriteScope,
  });
});
