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
});
