import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ProviderEffectiveSettings,
  ProviderEffectiveSettingsInput,
  ProviderSettingsInstanceNotFoundError,
} from "./providerEffectiveSettings.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const decode = Schema.decodeUnknownSync(ProviderEffectiveSettings);

describe("ProviderEffectiveSettings", () => {
  it("drops a row or file with a literal this client does not know instead of failing the result", () => {
    const decoded = decode({
      driver: "claude",
      rows: [
        { id: "model", value: "opus", source: "providerFile", editable: false },
        { id: "model", value: "opus", source: "someFutureSource", editable: false },
        { id: "someFutureRow", source: "appSetting", editable: true },
      ],
      unreadableFiles: [
        { path: "~/.claude/settings.json", reason: "permissionDenied" },
        { path: "~/.claude/settings.json", reason: "someFutureReason" },
      ],
      nothingConfigured: false,
      limitedPermissions: false,
    });
    expect(decoded.rows).toHaveLength(1);
    expect(decoded.unreadableFiles).toHaveLength(1);
  });
});

const rpc = WsRpcGroup.requests.get(WS_METHODS.serverGetProviderEffectiveSettings);
if (rpc === undefined) throw new Error("server.getProviderEffectiveSettings is not registered");
const decodeInput = Schema.decodeUnknownExit(rpc.payloadSchema);
const encodeInput = Schema.encodeSync(ProviderEffectiveSettingsInput);
const decodeSuccess = Schema.decodeUnknownSync(rpc.successSchema);
const encodeSuccess = Schema.encodeSync(rpc.successSchema as Schema.Codec<unknown, unknown>);
const encodeError = Schema.encodeSync(rpc.errorSchema as Schema.Codec<unknown, unknown>);
const decodeError = Schema.decodeUnknownSync(rpc.errorSchema);

describe("server.getProviderEffectiveSettings contract", () => {
  it("#268/AC-3 takes an instance id and nothing else", () => {
    expect(WS_METHODS.serverGetProviderEffectiveSettings).toBe(
      "server.getProviderEffectiveSettings",
    );
    expect(Exit.isSuccess(decodeInput({ instanceId: "work" }))).toBe(true);
    expect(Exit.isFailure(decodeInput({}))).toBe(true);
    expect(Exit.isFailure(decodeInput({ instanceId: "" }))).toBe(true);
    expect(encodeInput({ instanceId: ProviderInstanceId.make("work") })).toEqual({
      instanceId: "work",
    });
  });

  it("#268/AC-3 round-trips the success and the not-found error, and an older client tolerates unknown rows and sources", () => {
    const success = {
      driver: "claudeAgent",
      rows: [{ id: "model", value: "opus", source: "providerFile", editable: false }],
      unreadableFiles: [],
      nothingConfigured: false,
      limitedPermissions: false,
    };
    expect(encodeSuccess(decodeSuccess(success))).toEqual(success);

    const tolerated = decodeSuccess({
      ...success,
      rows: [...success.rows, { id: "futureRow", source: "appSetting", editable: true }],
    }) as { readonly rows: ReadonlyArray<unknown> };
    expect(tolerated.rows).toHaveLength(1);

    const notFound = new ProviderSettingsInstanceNotFoundError({
      instanceId: ProviderInstanceId.make("ghost"),
    });
    const wire = encodeError(notFound);
    expect(wire).toMatchObject({
      _tag: "ProviderSettingsInstanceNotFoundError",
      instanceId: "ghost",
    });
    expect(decodeError(wire)).toBeInstanceOf(ProviderSettingsInstanceNotFoundError);
  });
});
