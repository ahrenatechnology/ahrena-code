// oxlint-disable effecttsgo/node-builtin-import -- Standalone eval harness that spawns the Claude CLI outside an Effect runtime.
/**
 * Runs Claude models through the official `claude` CLI, which signs in by itself: this file reads
 * no token or credential file and builds no request to Anthropic. The CLI has its own tools off
 * and sees the case's tools as MCP servers on loopback that call back into the simulated world.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type CliTool = { readonly name: string; readonly [key: string]: unknown };
export type CliBlock = { readonly type: string; readonly [key: string]: unknown };
export type CliMessage = { readonly role: string; readonly content: ReadonlyArray<CliBlock> };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Variables the CLI child never gets: Anthropic's own (the API key, an auth token, a base URL) and
 * anything that looks like a credential. The CLI signs in with its own stored login, so the eval
 * forwards no secret. CLAUDE_CONFIG_DIR is a path, not a secret, and stays.
 */
const WITHHELD_ENV =
  /^(ANTHROPIC_|CLAUDE_CODE_OAUTH)|(TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIALS?)/i;
export const claudeEnv = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !WITHHELD_ENV.test(entry[0]),
    ),
  );

export type CliOptions = {
  readonly model: string;
  /** A file that holds the system prompt, which replaces the CLI's own. */
  readonly systemPromptFile: string;
  readonly effort?: string;
  /** MCP server names the CLI may call. Its tools are the only ones it has. */
  readonly servers?: ReadonlyArray<string>;
  /** The `--mcp-config` JSON for those servers. */
  readonly mcpConfig?: string;
  /** A JSON schema for a structured final answer. */
  readonly schema?: string;
};

/**
 * The CLI's arguments. Its built-in tools are off, nothing is saved to disk, settings files and
 * slash commands are ignored, the system prompt is replaced rather than appended to, and
 * `--strict-mcp-config` leaves the eval's servers as the only ones. The prompt arrives on stdin.
 */
export const claudeArgs = (options: CliOptions): Array<string> => [
  "-p",
  "--model",
  options.model,
  "--output-format",
  "stream-json",
  "--verbose",
  "--tools",
  "",
  "--strict-mcp-config",
  ...(options.mcpConfig === undefined ? [] : ["--mcp-config", options.mcpConfig]),
  ...(options.servers === undefined || options.servers.length === 0
    ? []
    : ["--allowedTools", options.servers.map((name) => `mcp__${name}`).join(",")]),
  "--setting-sources",
  "",
  "--disable-slash-commands",
  "--no-session-persistence",
  "--permission-mode",
  "dontAsk",
  "--system-prompt-file",
  options.systemPromptFile,
  ...(options.effort === undefined ? [] : ["--effort", options.effort]),
  ...(options.schema === undefined ? [] : ["--json-schema", options.schema]),
];

/** The server that holds tools whose API name has no `mcp__<server>__` prefix. */
export const FALLBACK_SERVER = "harness";
const MCP_NAME = /^mcp__(.+?)__(.+)$/;

type McpTool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
};
export type CliCatalog = {
  readonly servers: ReadonlyMap<string, ReadonlyArray<McpTool>>;
  /** The name the CLI shows the model, by the API name. Equal to it for every prefixed tool. */
  readonly cliName: ReadonlyMap<string, string>;
  /** The API name a tool call is answered and graded as, by the name the CLI shows. */
  readonly apiName: ReadonlyMap<string, string>;
};

/**
 * Splits the case's tools over MCP servers. A tool named `mcp__<server>__<tool>` stays on that
 * server, so the model sees the same name as on the API path; any other tool goes on `harness`.
 */
export const cliCatalog = (tools: ReadonlyArray<CliTool>): CliCatalog => {
  const servers = new Map<string, Array<McpTool>>();
  const cliName = new Map<string, string>();
  const apiName = new Map<string, string>();
  for (const tool of tools) {
    const [, prefixed, bare] = MCP_NAME.exec(tool.name) ?? [];
    const server = prefixed ?? FALLBACK_SERVER;
    const name = bare ?? tool.name;
    servers.set(server, [
      ...(servers.get(server) ?? []),
      {
        name,
        description: typeof tool.description === "string" ? tool.description : tool.name,
        inputSchema: isRecord(tool.input_schema)
          ? tool.input_schema
          : { type: "object", additionalProperties: true },
      },
    ]);
    cliName.set(tool.name, `mcp__${server}__${name}`);
    apiName.set(`mcp__${server}__${name}`, tool.name);
  }
  return { servers, cliName, apiName };
};

const RpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
});
const decodeRpc = Schema.decodeUnknownOption(RpcRequest);
const CallParams = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  _meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeCall = Schema.decodeUnknownOption(CallParams);
const InitParams = Schema.Struct({ protocolVersion: Schema.String });
const decodeInit = Schema.decodeUnknownOption(InitParams);

export type ToolAnswer = { readonly text: string; readonly isError: boolean };
/** Answers one call from the eval's world. `meta` is the call's MCP `_meta`, if the CLI sent any. */
export type CallTool = (
  apiName: string,
  input: Readonly<Record<string, unknown>>,
  meta: Readonly<Record<string, unknown>>,
) => Promise<ToolAnswer>;

const result = (id: string | number, value: unknown) => ({ jsonrpc: "2.0", id, result: value });
const failure = (id: string | number | undefined, code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

/** One JSON-RPC message for one server. A notification has no id and gets no answer. */
export const handleRpc = async (
  catalog: CliCatalog,
  server: string,
  body: unknown,
  callTool: CallTool,
): Promise<unknown> => {
  const request = Option.getOrUndefined(decodeRpc(body));
  if (request === undefined) return failure(undefined, -32600, "Invalid request.");
  const { id, method } = request;
  if (id === undefined) return undefined;
  if (method === "initialize") {
    const version = Option.getOrUndefined(decodeInit(request.params))?.protocolVersion;
    return result(id, {
      protocolVersion: version ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: server, version: "1.0.0" },
    });
  }
  if (method === "ping") return result(id, {});
  if (method === "tools/list") return result(id, { tools: catalog.servers.get(server) ?? [] });
  if (method === "tools/call") {
    const call = Option.getOrUndefined(decodeCall(request.params));
    const name =
      call === undefined ? undefined : catalog.apiName.get(`mcp__${server}__${call.name}`);
    if (call === undefined || name === undefined) return failure(id, -32602, "Unknown tool.");
    const answer = await callTool(name, call.arguments ?? {}, call._meta ?? {});
    return result(id, { content: [{ type: "text", text: answer.text }], isError: answer.isError });
  }
  return failure(id, -32601, "Method not found.");
};

const readBody = (request: NodeHttp.IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

export type McpServe = {
  /** The `--mcp-config` JSON that points the CLI at this process. */
  readonly config: string;
  readonly close: () => Promise<void>;
};

/**
 * Serves the catalog as streamable-HTTP MCP servers on 127.0.0.1, one path per server behind a
 * random secret, so nothing else on the machine reaches the sample's world. The process that
 * serves it is the eval itself, which keeps the world's state in reach without a second channel.
 */
export const serveMcp = async (catalog: CliCatalog, callTool: CallTool): Promise<McpServe> => {
  const secret = NodeCrypto.randomBytes(16).toString("hex");
  const server = NodeHttp.createServer((request, response) => {
    const [, token, name] = (request.url ?? "").split("/");
    const mcpServer = decodeURIComponent(name ?? "");
    if (token !== secret || !catalog.servers.has(mcpServer) || request.method !== "POST") {
      response.writeHead(token === secret && request.method !== "POST" ? 405 : 404).end();
      return;
    }
    readBody(request)
      .then((raw) => handleRpc(catalog, mcpServer, JSON.parse(raw) as unknown, callTool))
      .then((answer) => {
        if (answer === undefined) response.writeHead(202).end();
        else {
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify(answer));
        }
      })
      .catch(() => response.writeHead(500).end());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The MCP server did not bind to a TCP port.");
  }
  const { port } = address;
  const config = JSON.stringify({
    mcpServers: Object.fromEntries(
      [...catalog.servers.keys()].map((name) => [
        name,
        { type: "http", url: `http://127.0.0.1:${port}/${secret}/${encodeURIComponent(name)}` },
      ]),
    ),
  });
  return {
    config,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};

const textOf = (block: CliBlock) => (typeof block.text === "string" ? block.text : "");
const resultText = (content: unknown) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
          .join("")
      : "";

/**
 * The messages as the CLI's single prompt. `-p` takes one user message, so the turns before the
 * last one cannot be real assistant turns: they become a transcript the model reads. The last
 * user message is sent as written. Calls to ToolSearch are left out; every tool is already loaded.
 */
export const renderPrompt = (
  messages: ReadonlyArray<CliMessage>,
  cliName: ReadonlyMap<string, string>,
  skip: (name: string) => boolean,
): string => {
  const last = messages.at(-1);
  const current = last?.role === "user" ? last : undefined;
  const history = current === undefined ? messages : messages.slice(0, -1);
  const skipped = new Set<string>();
  const shown = (name: string) => cliName.get(name) ?? name;
  const render = (message: CliMessage, withText: boolean) => {
    const entries: Array<string> = [];
    // Blocks of one message that are text read as one entry: the captured reminders are many.
    let run: Array<string> = [];
    // The harness follows a ToolSearch result with its own "Tool loaded." text; only that one block goes with the call.
    let dropText = false;
    const flush = () => {
      if (run.length > 0) entries.push(`[${message.role}]\n${run.join("\n\n")}`);
      run = [];
    };
    for (const block of message.content) {
      if (block.type === "text") {
        if (withText && !dropText) run.push(textOf(block));
        dropText = false;
        continue;
      }
      dropText = false;
      flush();
      if (block.type === "tool_use") {
        const { id, name, input } = block as CliBlock & { id: string; name: string };
        if (skip(name)) skipped.add(id);
        else entries.push(`[assistant called ${shown(name)}]\n${JSON.stringify(input)}`);
      }
      if (block.type === "tool_result" && skipped.has(String(block.tool_use_id))) dropText = true;
      if (block.type === "tool_result" && !skipped.has(String(block.tool_use_id))) {
        const failed = block.is_error === true ? " (error)" : "";
        entries.push(`[tool result${failed}]\n${resultText(block.content)}`);
      }
    }
    flush();
    return entries;
  };
  const past = history.flatMap((message) => render(message, true));
  const results = current === undefined ? [] : render(current, false);
  const request = (current?.content ?? [])
    .filter((block) => block.type === "text")
    .map(textOf)
    .join("\n\n");
  const lines = [...past, ...results];
  if (lines.length === 0) return request;
  return [
    "<session_history>",
    "The session so far, oldest first. The tool calls were yours and their results are final.",
    "",
    lines.join("\n\n"),
    "</session_history>",
    "",
    request === "" ? "Continue from the last tool result." : request,
  ].join("\n");
};

const Usage = Schema.Struct({
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_creation_input_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  cache_read_input_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
});
const Block = Schema.StructWithRest(Schema.Struct({ type: Schema.String }), [
  Schema.Record(Schema.String, Schema.Unknown),
]);
const AssistantLine = Schema.Struct({
  type: Schema.Literal("assistant"),
  message: Schema.Struct({ id: Schema.optional(Schema.String), content: Schema.Array(Block) }),
});
const ResultLine = Schema.Struct({
  type: Schema.Literal("result"),
  is_error: Schema.optional(Schema.Boolean),
  result: Schema.optional(Schema.String),
  structured_output: Schema.optional(Schema.Unknown),
  total_cost_usd: Schema.optional(Schema.Number),
  usage: Schema.optional(Usage),
  stop_reason: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeAssistant = Schema.decodeUnknownOption(AssistantLine);
const decodeResult = Schema.decodeUnknownOption(ResultLine);
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export type CliResult = typeof ResultLine.Type;
export type CliAssistant = typeof AssistantLine.Type;

export type CliRun = {
  readonly code: number | null;
  readonly stderr: string;
  readonly result: CliResult | undefined;
};

/**
 * Runs the CLI with `prompt` on stdin and reports each assistant line to `onAssistant` as it
 * arrives. `signal` kills this child, and only it, when the sample stops early or runs out of time.
 */
export const runClaude = (
  args: ReadonlyArray<string>,
  prompt: string,
  cwd: string,
  signal: AbortSignal,
  onAssistant: (line: CliAssistant) => void,
): Promise<CliRun> =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn("claude", [...args], {
      cwd,
      env: claudeEnv(process.env),
      signal,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffered = "";
    let stderr = "";
    let final: CliResult | undefined;
    const take = (line: string) => {
      const raw = Option.getOrUndefined(decodeLine(line));
      if (raw === undefined) return;
      const assistant = Option.getOrUndefined(decodeAssistant(raw));
      if (assistant !== undefined) onAssistant(assistant);
      final = Option.getOrUndefined(decodeResult(raw)) ?? final;
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      lines.filter((line) => line.trim() !== "").forEach(take);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4_000);
    });
    child.on("error", (error) => {
      if (signal.aborted) resolve({ code: null, stderr, result: final });
      else reject(error);
    });
    child.on("close", (code) => {
      if (buffered.trim() !== "") take(buffered);
      resolve({ code, stderr, result: final });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(prompt);
  });

export type CliSession = Omit<CliOptions, "systemPromptFile"> & {
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly signal: AbortSignal;
  readonly onAssistant?: (line: CliAssistant) => void;
};

/**
 * One CLI run in a scratch directory that holds the system prompt and is removed afterwards. The
 * CLI starts there, so it finds no project files, and it has no tool that could write to them.
 */
export const claudeSession = async ({
  systemPrompt,
  prompt,
  signal,
  onAssistant,
  ...options
}: CliSession): Promise<CliRun> => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mcp-tool-use-cli-"));
  try {
    const systemPromptFile = NodePath.join(dir, "system.txt");
    await NodeFSP.writeFile(systemPromptFile, systemPrompt);
    const args = claudeArgs({ ...options, systemPromptFile });
    return await runClaude(args, prompt, dir, signal, (line) => onAssistant?.(line));
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
};

/** The run's final result, or an error that says why the CLI did not finish. */
export const finalResult = (run: CliRun): CliResult => {
  const { result } = run;
  if (run.code !== 0 || result === undefined || result.is_error === true) {
    const why = (result?.result ?? run.stderr).trim().slice(0, 500);
    throw new Error(`The claude CLI did not finish (exit ${run.code}): ${why}`);
  }
  return result;
};

/** Token counts of a CLI result, in the eval's usage shape. */
export const cliUsage = (
  result: CliResult,
): { input: number; output: number; cacheWrite: number; cacheRead: number } => ({
  input: result.usage?.input_tokens ?? 0,
  output: result.usage?.output_tokens ?? 0,
  cacheWrite: result.usage?.cache_creation_input_tokens ?? 0,
  cacheRead: result.usage?.cache_read_input_tokens ?? 0,
});

/** Fails with what to do when the `claude` binary is missing. The check starts no model. */
export const checkClaudeCli = (): void => {
  try {
    NodeChildProcess.execFileSync("claude", ["--version"], {
      env: claudeEnv(process.env),
      stdio: "pipe",
    });
  } catch (cause) {
    throw new Error(
      "Set ANTHROPIC_API_KEY, or install the Claude CLI and sign in with `claude` to run on a subscription. ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL are never used.",
      { cause },
    );
  }
};

/** A signal and the one call that fires it, for code that cannot build an AbortController. */
export const stopSwitch = (): { signal: AbortSignal; stop: () => void } => {
  const controller = new AbortController();
  return { signal: controller.signal, stop: () => controller.abort() };
};
