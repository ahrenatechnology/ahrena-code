import { assert, describe, it } from "@effect/vitest";
import { makeMemory } from "./VpnMemory.ts";

describe("makeMemory", () => {
  it("starts with no document, no session and an unknown helper", () => {
    const memory = makeMemory();
    assert.strictEqual(memory.document, null);
    assert.strictEqual(memory.session, null);
    assert.strictEqual(memory.helper, "unknown");
    assert.strictEqual(memory.storageFailed, false);
    assert.strictEqual(memory.polling, false);
    assert.strictEqual(memory.engineMayRun, null);
  });

  it("gives each module its own connections map", () => {
    const first = makeMemory();
    const second = makeMemory();
    first.connections.set("atlas", { phase: "connecting" });
    assert.strictEqual(second.connections.size, 0);
  });
});
