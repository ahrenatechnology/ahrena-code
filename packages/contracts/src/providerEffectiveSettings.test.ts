import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ProviderEffectiveSettings } from "./providerEffectiveSettings.ts";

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
