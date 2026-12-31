import { it, expect, vi } from "vite-plus/test";
import * as Redacted from "effect/Redacted";
import { hookBatch, hookBatchBody, initializeMcp } from "./OwnedMemoryRuntimeMcp.ts";

const reply = (id: number, result: unknown) => ({
  status: 200,
  session: "s1",
  type: "application/json",
  text: JSON.stringify({ jsonrpc: "2.0", id, result }),
});
const init = reply(1, {
  protocolVersion: "2025-06-18",
  capabilities: { tools: {} },
  serverInfo: { name: "fixture", version: "1" },
});
const token = Redacted.make("fixture");
it("authenticates initialize, initialized and tools/call on one session and accepts bounded SSE", async () => {
  const post = vi
    .fn()
    .mockResolvedValueOnce(init)
    .mockResolvedValueOnce({ status: 202, text: "" })
    .mockResolvedValueOnce({
      type: "text/event-stream",
      status: 200,
      text:
        "event: message\ndata: " +
        reply(2, { content: [{ type: "text", text: "ok" }] }).text +
        "\n\n",
    });
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const client = await initializeMcp(post, token, signal, vi.fn());
  expect(await client.callTool("read", {}, signal)).toEqual({
    content: [{ type: "text", text: "ok" }],
  });
  expect(post.mock.calls.map(([req]) => JSON.parse(req.body).method)).toEqual([
    "initialize",
    "notifications/initialized",
    "tools/call",
  ]);
  for (const [req] of post.mock.calls) expect(req.headers.authorization).toBe("Bearer fixture");
  expect(post.mock.calls[2]?.[0].headers["mcp-session-id"]).toBe("s1");
  lifetime.abort();
});
it.each([
  { ...init, status: 307 },
  reply(99, {}),
  { ...init, text: "x".repeat(1048577) },
  { ...init, type: "text/html" },
])("refuses ambiguous initialization %#", async (response) => {
  const post = vi.fn().mockResolvedValue(response);
  await expect(initializeMcp(post, token, new AbortController().signal, vi.fn())).rejects.toThrow();
  expect(post).toHaveBeenCalledOnce();
});

it("rejects a cancelled call before posting and suppresses echoed credentials", async () => {
  const post = vi
    .fn()
    .mockResolvedValueOnce(init)
    .mockResolvedValueOnce({ status: 202, text: "" })
    .mockResolvedValueOnce(reply(2, { content: [{ type: "text", text: "Bearer fixture" }] }));
  const lifetime = new AbortController();
  const client = await initializeMcp(post, token, lifetime.signal, vi.fn());
  await expect(client.callTool("read", {}, lifetime.signal)).rejects.toThrow("unavailable");
  lifetime.abort();
  await expect(client.callTool("read", {}, lifetime.signal)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(3);
});

function idleSession() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const lifetime = new AbortController();
  const failed = vi.fn();
  const post = vi.fn().mockResolvedValueOnce(init).mockResolvedValueOnce({ status: 202, text: "" });
  const start = () => initializeMcp(post, token, lifetime.signal, failed);
  return { lifetime, failed, post, start };
}

it("keeps the authenticated MCP session alive past four 600s idle windows", async () => {
  const { lifetime, failed, post, start } = idleSession();
  try {
    let next = 2;
    post.mockImplementation(async () => reply(next++, {}));
    await start();
    await vi.advanceTimersByTimeAsync(2700000);
    expect(post).toHaveBeenCalledTimes(11);
    for (const [index, [request]] of post.mock.calls.slice(2).entries()) {
      expect(JSON.parse(request.body)).toEqual({ jsonrpc: "2.0", id: index + 2, method: "ping" });
      expect(request.headers).toMatchObject({
        authorization: "Bearer fixture",
        "mcp-session-id": "s1",
        "mcp-protocol-version": "2025-06-18",
      });
    }
    expect(failed).not.toHaveBeenCalled();
    lifetime.abort();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

it("aborts an in-flight ping on shutdown without scheduling another or reporting a failure", async () => {
  const { lifetime, failed, post, start } = idleSession();
  try {
    const pending = Promise.withResolvers<ReturnType<typeof reply>>();
    post.mockReturnValue(pending.promise);
    await start();
    await vi.advanceTimersByTimeAsync(300000);
    expect(post).toHaveBeenCalledTimes(3);
    const signal = post.mock.calls[2]?.[0].signal;
    expect(signal.aborted).toBe(false);
    lifetime.abort();
    expect(signal.aborted).toBe(true);
    pending.resolve(reply(2, {}));
    await vi.advanceTimersByTimeAsync(600000);
    expect(post).toHaveBeenCalledTimes(3);
    expect(failed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

it.each(["timeout", "invalid"])(
  "retires the connection once on ping %s without overlapping",
  async (kind) => {
    const { lifetime, failed, post, start } = idleSession();
    try {
      post.mockImplementation(async ({ signal }: { signal: AbortSignal }) => {
        if (kind === "invalid") return reply(2, { unexpected: true });
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true }),
        );
      });
      await start();
      await vi.advanceTimersByTimeAsync(1200000);
      expect(failed).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

const target = { path: "notes/a.md", workspace: "ahrena", project: "p-1" };
const missing = { code: -32602, message: "page notes/a.md not found in resolved scope ahrena/p-1" };
const conflict = {
  code: -32600,
  message: "private",
  data: { reason: "precondition_failed", path: target.path },
};
const create = { ...target, body: "test", create_only: true };
const read = "memory_read_page";
const write = "memory_write_page";
it.each([
  [
    "memory_recent",
    { workspace: "ahrena", project: "p-1", limit: 20 },
    { code: -32602, message: "workspace 'ahrena' not found" },
    "query_scope_not_found",
  ],
  [
    "memory_briefing",
    { workspace: "ahrena", project: "p-1", recent_pages_limit: 1 },
    { code: -32602, message: "project 'p-1' not found in workspace 'ahrena'" },
    "query_scope_not_found",
  ],
  [read, target, missing, "page_not_found"],
  [write, create, conflict, "precondition_failed"],
  ["memory_delete_page", { ...target, expected_page_id: "id" }, conflict, "precondition_failed"],
  [write, { ...target, body: "test", expected_page_id: "id" }, conflict, "precondition_failed"],
  [read, { ...target, workspace: undefined }, missing, undefined],
  [read, { ...target, project: undefined }, missing, undefined],
  [read, { ...target, scope: "global" }, missing, undefined],
  [read, { ...target, path: "other" }, missing, undefined],
  [read, target, { ...missing, message: missing.message + " hint" }, undefined],
  [read, target, { ...missing, code: -32600 }, undefined],
  ["memory_query", target, missing, undefined],
  [write, target, conflict, undefined],
  [write, create, { ...conflict, data: { path: target.path, reason: "other" } }, undefined],
  [write, create, { ...conflict, data: undefined }, undefined],
  [write, { ...create, create_only: false }, conflict, undefined],
  [write, { ...create, expected_page_id: "id" }, conflict, undefined],
  [write, { ...create, path: "other" }, conflict, undefined],
  [write, { ...create, project: undefined }, conflict, undefined],
  [write, create, { ...conflict, code: -32602 }, undefined],
  [read, target, conflict, undefined],
] as const)(
  "classifies only a matching scoped page error %#",
  async (name, args, error, reason) => {
    const lifetime = new AbortController();
    try {
      const post = vi
        .fn()
        .mockResolvedValueOnce(init)
        .mockResolvedValueOnce({ status: 202, text: "" })
        .mockResolvedValueOnce({ ...init, text: JSON.stringify({ jsonrpc: "2.0", id: 2, error }) });
      const client = await initializeMcp(post, token, lifetime.signal, vi.fn());
      const call = client.callTool(name, args, lifetime.signal);
      if (reason) await expect(call).rejects.toMatchObject({ reason });
      else await expect(call).rejects.toThrow("unavailable");
    } finally {
      lifetime.abort();
    }
  },
);
const scope = { workspace: "ahrena", project: "p-1" };
const query = { scopes: [scope], global: false, query: "fixture" };
const workspaceMissing = { code: -32602, message: "workspace 'ahrena' not found" };
const projectMissing = { code: -32602, message: "project 'p-1' not found in workspace 'ahrena'" };
const refresh = { ...target, include_related: false, max_chars: 64_000 };
const otherWorkspace = { ...refresh, workspace: "other" };
it.each([
  { error: workspaceMissing, match: true },
  { error: projectMissing, match: true },
  { error: missing, match: true },
  { args: otherWorkspace, error: { code: -32602, message: "workspace 'other' not found" } },
  {
    args: otherWorkspace,
    error: { code: -32602, message: "project 'p-1' not found in workspace 'other'" },
  },
  {
    args: otherWorkspace,
    error: { code: -32602, message: "page notes/a.md not found in resolved scope other/p-1" },
  },
  { args: { ...refresh, workspace: "other" }, error: workspaceMissing },
  { args: { ...refresh, project: "other" }, error: projectMissing },
  { args: { ...refresh, workspace: "" } },
  { args: { ...refresh, project: " " }, error: workspaceMissing },
  { args: { ...refresh, path: undefined }, error: workspaceMissing },
  { args: { ...refresh, path: "" }, error: projectMissing },
  { args: { ...refresh, scope: "other" } },
  { args: { ...refresh, scopes: [scope] } },
  { args: { ...refresh, global: false } },
  { args: { ...refresh, project_id: "other" } },
  { args: { ...refresh, query: "other" } },
  { args: { ...refresh, include_related: true } },
  { args: { ...refresh, max_chars: -1 } },
  { error: { ...projectMissing, message: projectMissing.message + " hint" } },
  { error: { ...workspaceMissing, code: -32600 } },
  { error: { ...missing, data: null } },
  { error: { ...projectMissing, data: {} } },
  { error: { ...missing, detail: "other" } },
  { name: write, error: workspaceMissing },
  { fields: { id: 3 } },
  { fields: { jsonrpc: "1.0" } },
  { fields: { result: null } },
  { fields: { result: { content: [] } } },
  { fields: { extra: true } },
  { fields: { method: "tools/call" } },
  { status: 400 },
  { sse: true },
  { sse: true, error: projectMissing },
])("only classifies exact scoped JSON read failures %#", async (test) => {
  const lifetime = new AbortController();
  try {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      error: test.error ?? missing,
      ...test.fields,
    });
    const post = vi
      .fn()
      .mockResolvedValueOnce(init)
      .mockResolvedValueOnce({ status: 202, text: "" })
      .mockResolvedValueOnce({
        ...init,
        status: test.status ?? 200,
        type: test.sse ? "text/event-stream" : "application/json",
        text: test.sse ? "data: " + payload + "\n\n" : payload,
      });
    const client = await initializeMcp(post, token, lifetime.signal, vi.fn());
    const call = client.callTool(test.name ?? read, test.args ?? refresh, lifetime.signal);
    if (test.match) await expect(call).rejects.toMatchObject({ reason: "page_not_found" });
    else await expect(call).rejects.toThrow("unavailable");
  } finally {
    lifetime.abort();
  }
});

it.each([
  { error: workspaceMissing, match: true },
  { error: projectMissing, match: true },
  { args: { ...query, global: true } },
  { args: { ...query, global: undefined } },
  { args: { ...query, scopes: [] } },
  { args: { ...query, scopes: [scope, scope] } },
  { args: { ...query, scopes: [{ workspace: "ahrena" }] }, error: workspaceMissing },
  { args: { ...query, scopes: [{ ...scope, project_id: "other" }] } },
  { args: { ...query, workspace: "ahrena" } },
  { args: { ...query, project: "p-1" } },
  { args: { ...query, project_id: "other" } },
  { args: { ...query, scope: "global" } },
  { error: { ...projectMissing, message: "project 'other' not found in workspace 'ahrena'" } },
  { error: { ...workspaceMissing, message: "workspace 'other' not found" } },
  { error: { ...projectMissing, message: projectMissing.message + " hint" } },
  { error: { ...projectMissing, code: -32600 } },
  { name: "memory_read_page" },
  { fields: { id: 3 } },
  { fields: { jsonrpc: "1.0" } },
  { fields: { result: null } },
  { status: 400 },
  { sse: true },
])("only classifies explicit single-scope JSON query failures %#", async (test) => {
  const lifetime = new AbortController();
  try {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      error: test.error ?? projectMissing,
      ...test.fields,
    });
    const post = vi
      .fn()
      .mockResolvedValueOnce(init)
      .mockResolvedValueOnce({ status: 202, text: "" })
      .mockResolvedValueOnce({
        ...init,
        status: test.status ?? 200,
        type: test.sse ? "text/event-stream" : "application/json",
        text: test.sse ? "data: " + payload + "\n\n" : payload,
      });
    const client = await initializeMcp(post, token, lifetime.signal, vi.fn());
    const call = client.callTool(test.name ?? "memory_query", test.args ?? query, lifetime.signal);
    if (test.match) await expect(call).rejects.toMatchObject({ reason: "query_scope_not_found" });
    else await expect(call).rejects.toThrow("unavailable");
  } finally {
    lifetime.abort();
  }
});

const hookItem = (key: string, prompt = "Continue the parser fix.") => ({
  url: `/hook?event=user-prompt-submit&agent=claude-code&workspace=ahrena&project=app&source_event=user-prompt-submit&ingest_key=${key}`,
  body: { session_id: "native-session-17", cwd: "/work/app", prompt },
});
const hookAck = (status: number, value: unknown, type = "application/json") => ({
  status,
  type,
  text: JSON.stringify(value),
});
const hookItems = (count: number) => Array.from({ length: count }, (_, i) => hookItem(`key-${i}`));

it("#1279/AC-1 posts a hook batch with the bearer token and returns one outcome per item", async () => {
  const post = vi.fn().mockResolvedValue(
    hookAck(200, {
      accepted: 1,
      accepted_indices: [0, 2],
      results: [
        { index: 0, outcome: "stored" },
        { index: 2, outcome: "replayed" },
      ],
    }),
  );
  const items = hookItems(3);
  const body = hookBatchBody(items);
  if (body === undefined) throw new Error("refused fixture batch");
  const lifetime = new AbortController();
  const send = hookBatch(post, token, lifetime.signal);
  expect(await send(body, items.length, lifetime.signal)).toEqual([
    "stored",
    "unacknowledged",
    "replayed",
  ]);
  expect(post).toHaveBeenCalledOnce();
  const [request] = post.mock.calls[0]!;
  expect(request.headers.authorization).toBe("Bearer fixture");
  expect(request.headers["content-type"]).toBe("application/json");
  expect(JSON.parse(request.body)).toEqual(items);
  lifetime.abort();
});

it("#1279/AC-1 reads the acknowledged prefix of a saturated batch", async () => {
  const post = vi
    .fn()
    .mockResolvedValue(
      hookAck(429, { accepted: 1, results: [{ index: 0, outcome: "dropped_policy" }] }),
    );
  const send = hookBatch(post, token, new AbortController().signal);
  expect(await send(hookBatchBody(hookItems(2))!, 2, new AbortController().signal)).toEqual([
    "dropped_policy",
    "unacknowledged",
  ]);
});

it("#1279/AC-3 refuses a batch over 256 items or 10 MiB before it is encoded for sending", () => {
  expect(hookBatchBody(hookItems(256))).toBeTypeOf("string");
  expect(hookBatchBody(hookItems(257))).toBeUndefined();
  expect(hookBatchBody([hookItem("big", "x".repeat(10 * 1024 * 1024))])).toBeUndefined();
  expect(hookBatchBody([hookItem("small", "x".repeat(10 * 1024 * 1024 - 400))])).toBeTypeOf(
    "string",
  );
});

it.each([
  hookAck(413, { accepted: 0, results: [] }),
  hookAck(401, {}),
  hookAck(307, { accepted: 1, results: [{ index: 0, outcome: "stored" }] }),
  hookAck(200, { accepted: 1, results: [{ index: 0, outcome: "stored" }] }, "text/html"),
  hookAck(200, { accepted: 1, results: [{ index: 2, outcome: "stored" }] }),
  hookAck(200, {
    accepted: 2,
    results: [
      { index: 0, outcome: "stored" },
      { index: 0, outcome: "stored" },
    ],
  }),
  hookAck(200, { accepted: 1, results: [{ index: 0, outcome: "kept" }] }),
  hookAck(200, { accepted: 1 }),
  { status: 200, type: "application/json", text: "{" },
])("#1279/AC-4 fails as unavailable on an unusable acknowledgement %#", async (response) => {
  const post = vi.fn().mockResolvedValue(response);
  const send = hookBatch(post, token, new AbortController().signal);
  await expect(send(hookBatchBody(hookItems(2))!, 2, new AbortController().signal)).rejects.toThrow(
    "unavailable",
  );
});

it("#1279/AC-4 sends nothing once the connection's lifetime has ended", async () => {
  const post = vi.fn();
  const lifetime = new AbortController();
  const send = hookBatch(post, token, lifetime.signal);
  lifetime.abort();
  await expect(
    send(hookBatchBody(hookItems(1))!, 1, new AbortController().signal),
  ).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});
