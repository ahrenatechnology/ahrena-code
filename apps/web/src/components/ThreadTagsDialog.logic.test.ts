import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { sendThreadTagChange } from "./ThreadTagsDialog.logic";

const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const detail = "provider rejected the write: account 4242 over quota";

describe("sendThreadTagChange", () => {
  it("logs a failed change as named fields, without what the failure said", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await sendThreadTagChange(
      async () => ({ ok: false, error: new Error(detail) }),
      { environmentId, threadId, tag: "cliente-x", tagged: true },
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("4242");
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      operation: "thread-tags-update",
      environmentId,
      threadId,
      errorType: "error",
    });
    warn.mockRestore();
  });
});
