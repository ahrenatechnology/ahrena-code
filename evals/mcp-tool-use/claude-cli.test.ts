// oxlint-disable effecttsgo/node-builtin-import -- Test fixture reads and writes a real temporary file.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";

import {
  claudeArgs,
  claudeEnv,
  claudeSession,
  cliCatalog,
  renderPrompt,
  serveMcp,
  stopSwitch,
} from "./claude-cli.ts";

const McpConfig = Schema.fromJsonString(
  Schema.Struct({
    mcpServers: Schema.Record(Schema.String, Schema.Struct({ url: Schema.String })),
  }),
);
const Listed = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  }),
});
const Seen = Schema.fromJsonString(
  Schema.Struct({
    args: Schema.Array(Schema.String),
    env: Schema.Record(Schema.String, Schema.String),
    system: Schema.String,
  }),
);
const decodeConfig = Schema.decodeSync(McpConfig);
const decodeListed = Schema.decodeUnknownSync(Listed);
const decodeSeen = Schema.decodeSync(Seen);
const flagValue = (args: ReadonlyArray<string>, flag: string) => args[args.indexOf(flag) + 1];

it("keeps the CLI to the eval's own tools, with nothing saved and no inherited config", () => {
  const args = claudeArgs({
    model: "claude-haiku-5-5",
    systemPromptFile: "/scratch/system.txt",
    servers: ["harness", "t3"],
    mcpConfig: "{}",
  });
  assert.strictEqual(flagValue(args, "--tools"), "");
  assert.isTrue(args.includes("--strict-mcp-config"));
  assert.isTrue(args.includes("--no-session-persistence"));
  assert.strictEqual(flagValue(args, "--setting-sources"), "");
  assert.strictEqual(flagValue(args, "--permission-mode"), "dontAsk");
  assert.strictEqual(flagValue(args, "--allowedTools"), "mcp__harness,mcp__t3");
  assert.strictEqual(flagValue(args, "--system-prompt-file"), "/scratch/system.txt");
  for (const flag of [
    "--append-system-prompt",
    "--resume",
    "--continue",
    "--bare",
    "--dangerously-skip-permissions",
  ]) {
    assert.isFalse(args.includes(flag), flag);
  }
  // A run without servers, like the shell simulator, gets no MCP config and no allowlist.
  const shell = claudeArgs({ model: "claude-haiku-5-5", systemPromptFile: "/scratch/system.txt" });
  assert.isFalse(shell.includes("--mcp-config"));
  assert.isFalse(shell.includes("--allowedTools"));
  assert.strictEqual(flagValue(shell, "--tools"), "");
});

it("withholds every credential variable from the CLI child", () => {
  const env = claudeEnv({
    ANTHROPIC_API_KEY: "a",
    ANTHROPIC_AUTH_TOKEN: "b",
    ANTHROPIC_BASE_URL: "http://elsewhere",
    CLAUDE_CODE_OAUTH_TOKEN: "c",
    GITHUB_TOKEN: "d",
    AWS_SECRET_ACCESS_KEY: "e",
    PATH: "/bin",
    HOME: "/home/me",
    CLAUDE_CONFIG_DIR: "/home/me/.claude",
  });
  assert.deepStrictEqual(Object.keys(env).sort(), ["CLAUDE_CONFIG_DIR", "HOME", "PATH"]);
});

it("serves the case's tools over MCP and answers each call from the world", async () => {
  const catalog = cliCatalog([
    { name: "Bash", description: "Run a command", input_schema: { type: "object" } },
    { name: "mcp__t3__delegate_task", description: "Delegate", input_schema: { type: "object" } },
  ]);
  const calls: Array<string> = [];
  const mcp = await serveMcp(catalog, async (name, input, meta) => {
    calls.push(`${name}:${JSON.stringify(input)}:${JSON.stringify(meta)}`);
    return { text: "done", isError: false };
  });
  try {
    const { mcpServers: servers } = decodeConfig(mcp.config);
    assert.deepStrictEqual(Object.keys(servers).sort(), ["harness", "t3"]);
    const harness = servers.harness?.url ?? "";
    assert.match(harness, /^http:\/\/127\.0\.0\.1:\d+\//);
    const rpc = (url: string, body: unknown, method = "POST") =>
      new Promise<{ status: number; json: () => unknown }>((resolve, reject) => {
        const request = NodeHttp.request(url, { method }, (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => (text += chunk));
          response.on("end", () =>
            resolve({ status: response.statusCode ?? 0, json: () => JSON.parse(text) }),
          );
        });
        request.on("error", reject);
        request.end(method === "POST" ? JSON.stringify(body) : undefined);
      });
    const listed = decodeListed(
      (await rpc(harness, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json(),
    );
    assert.deepStrictEqual(
      listed.result.tools.map((tool) => [tool.name, tool.description]),
      [["Bash", "Run a command"]],
    );
    await rpc(harness, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "Bash", arguments: { command: "ls" }, _meta: { id: "toolu_1" } },
    });
    assert.deepStrictEqual(calls, ['Bash:{"command":"ls"}:{"id":"toolu_1"}']);
    assert.strictEqual((await rpc(harness, undefined, "GET")).status, 405);
    const wrongSecret = harness.replace(/\/[0-9a-f]{32}\//, "/00000000000000000000000000000000/");
    assert.strictEqual((await rpc(wrongSecret, { jsonrpc: "2.0", id: 3 })).status, 404);
  } finally {
    await mcp.close();
  }
});

it("runs the claude binary with its arguments and no credential in its environment", async () => {
  // Not under os.tmpdir(), which may be mounted noexec.
  const root = NodePath.join(import.meta.dirname, "../node_modules/.cache/test-executables");
  NodeFS.mkdirSync(root, { recursive: true });
  const dir = NodeFS.mkdtempSync(NodePath.join(root, "fake-claude-"));
  const record = NodePath.join(dir, "seen.json");
  NodeFS.writeFileSync(
    NodePath.join(dir, "claude"),
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args: process.argv.slice(2), env: process.env, system: fs.readFileSync(process.argv[process.argv.indexOf("--system-prompt-file") + 1], "utf8") }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.01 }));
`,
    { mode: 0o755 },
  );
  // spawn() skips a PATH entry it cannot execute and starts the next `claude`.
  NodeFS.accessSync(NodePath.join(dir, "claude"), NodeFS.constants.X_OK);
  NodeFS.symlinkSync(process.execPath, NodePath.join(dir, "node"));
  const saved = { ...process.env };
  process.env.PATH = dir;
  process.env.ANTHROPIC_API_KEY = "sentinel-api-key";
  process.env.ANTHROPIC_AUTH_TOKEN = "sentinel-auth-token";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "sentinel-oauth-token";
  try {
    // Checked before spawning, so no installed `claude` can be started.
    assert.strictEqual(process.env.PATH, dir);
    const run = await claudeSession({
      model: "claude-haiku-5-5",
      systemPrompt: "the system prompt",
      prompt: "hello",
      signal: stopSwitch().signal,
    });
    const seen = decodeSeen(NodeFS.readFileSync(record, "utf8"));
    assert.strictEqual(seen.system, "the system prompt");
    assert.strictEqual(flagValue(seen.args, "--tools"), "");
    assert.isTrue(seen.args.includes("--no-session-persistence"));
    assert.isTrue(seen.args.includes("--strict-mcp-config"));
    assert.deepStrictEqual(
      Object.keys(seen.env).filter((name) => /^ANTHROPIC_|OAUTH/.test(name)),
      [],
    );
    assert.notInclude(JSON.stringify(seen.args), "sentinel");
    assert.notInclude(JSON.stringify(run), "sentinel");
    assert.strictEqual(run.result?.total_cost_usd, 0.01);
  } finally {
    for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) {
      delete process.env[name];
    }
    process.env.PATH = saved.PATH;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("renders earlier turns as a transcript and drops ToolSearch calls", () => {
  const prompt = renderPrompt(
    [
      {
        role: "user",
        content: [
          { type: "text", text: "first" },
          { type: "text", text: "second" },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "ToolSearch", input: { query: "x" } }],
      },
      { role: "user", content: [{ type: "text", text: "now" }] },
    ],
    new Map(),
    (name) => name === "ToolSearch",
  );
  assert.include(prompt, "<session_history>");
  assert.include(prompt, "first\n\nsecond");
  assert.notInclude(prompt, "ToolSearch");
  const loaded = renderPrompt(
    [
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "ToolSearch", input: {} }],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "refs" },
          { type: "text", text: "Tool loaded." },
        ],
      },
      { role: "user", content: [{ type: "text", text: "now" }] },
    ],
    new Map(),
    (name) => name === "ToolSearch",
  );
  assert.notInclude(loaded, "Tool loaded.");
  assert.notInclude(loaded, "refs");
  assert.include(prompt, "now");
});

it("#346/AC-1 #346/AC-2 drops only the text right after a skipped ToolSearch result", () => {
  const prompt = renderPrompt(
    [
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "ToolSearch", input: {} }],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "refs" },
          { type: "text", text: "Tool loaded." },
          { type: "text", text: "kept after the result" },
        ],
      },
      { role: "user", content: [{ type: "text", text: "now" }] },
    ],
    new Map(),
    (name) => name === "ToolSearch",
  );
  assert.notInclude(prompt, "Tool loaded.");
  assert.notInclude(prompt, "refs");
  assert.include(prompt, "kept after the result");
});
