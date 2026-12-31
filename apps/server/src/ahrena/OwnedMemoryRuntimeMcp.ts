import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { hookOutcomes, type HookBatchItem, type HookOutcome } from "./OwnedMemory.ts";

export const maxBytes = 1024 * 1024;
interface Response {
  readonly status: number;
  readonly text: string;
  readonly session?: string | undefined;
  readonly type?: string | undefined;
}
type Post = (request: {
  body: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}) => Promise<Response>;
interface Client {
  readonly callTool: (
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

const Envelope = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Number,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
});
const Initialized = Schema.Struct({
  protocolVersion: Schema.Literals(["2025-06-18", "2025-03-26", "2025-11-25"]),
  capabilities: Schema.Struct({ tools: Schema.Struct({}) }),
  serverInfo: Schema.Struct({ name: Schema.String, version: Schema.String }),
});
const ToolResult = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })),
  isError: Schema.optional(Schema.Literal(false)),
});

const isEnvelope = Schema.is(Envelope);
const isToolRequest = Schema.is(
  Schema.Struct({
    method: Schema.Literal("tools/call"),
    params: Schema.Struct({
      name: Schema.String,
      arguments: Schema.Record(Schema.String, Schema.Unknown),
    }),
  }),
);
const isRpcError = Schema.is(
  Schema.Struct({
    code: Schema.Number,
    message: Schema.String,
    data: Schema.optional(Schema.Unknown),
  }),
);
const isConflict = Schema.is(
  Schema.Struct({ reason: Schema.Literal("precondition_failed"), path: Schema.String }),
);

export class ToolFailure extends Schema.TaggedError<ToolFailure>()("OwnedMemoryToolFailure", {
  reason: Schema.Literals(["page_not_found", "precondition_failed", "query_scope_not_found"]),
}) {}
export const isToolFailure = Schema.is(ToolFailure);

const isSingleScope = Schema.is(
  Schema.Tuple([Schema.Struct({ workspace: Schema.String, project: Schema.String })]),
);

function missingQueryScope(args: Readonly<Record<string, unknown>>, message: string) {
  if (
    args.global !== false ||
    !isSingleScope(args.scopes) ||
    ["workspace", "project", "project_id", "scope"].some((key) => Object.hasOwn(args, key))
  )
    return false;
  const [scope] = args.scopes;
  const { workspace, project } = scope;
  if (Object.keys(scope).length !== 2 || !workspace.trim() || !project.trim()) return false;
  return (
    message === `workspace '${workspace}' not found` ||
    message === `project '${project}' not found in workspace '${workspace}'`
  );
}

const readKeys = new Set(["workspace", "project", "path", "include_related", "max_chars"]);

function classifyToolError(body: string, envelope: typeof Envelope.Type, type: string) {
  const { error } = envelope;
  const request: unknown = JSON.parse(body);
  if (!isToolRequest(request) || !isRpcError(error)) return;
  const { name, arguments: args } = request.params;
  if (
    name === "memory_query" &&
    type === "application/json" &&
    error.code === -32602 &&
    missingQueryScope(args, error.message)
  )
    throw new ToolFailure({ reason: "query_scope_not_found" });
  const { workspace, project, path, expected_page_id: expected, create_only: create } = args;
  if (
    workspace === "ahrena" &&
    typeof project === "string" &&
    project.trim() &&
    ((name === "memory_recent" && args.limit === 20) ||
      (name === "memory_briefing" && args.recent_pages_limit === 1)) &&
    Object.keys(args).length === 3 &&
    type === "application/json" &&
    error.code === -32602 &&
    Object.keys(error).length === 2 &&
    Object.keys(envelope).length === 3 &&
    missingQueryScope({ global: false, scopes: [{ workspace, project }] }, error.message)
  )
    throw new ToolFailure({ reason: "query_scope_not_found" });
  if (
    typeof workspace !== "string" ||
    !workspace.trim() ||
    typeof project !== "string" ||
    !project.trim() ||
    typeof path !== "string" ||
    !path.trim() ||
    args.scope !== undefined ||
    args.project_id !== undefined
  )
    return;
  if (
    name === "memory_read_page" &&
    workspace === "ahrena" &&
    type === "application/json" &&
    Object.keys(envelope).length === 3 &&
    Object.keys(error).length === 2 &&
    error.code === -32602 &&
    Object.keys(args).every((key) => readKeys.has(key)) &&
    (args.include_related === undefined || args.include_related === false) &&
    (args.max_chars === undefined ||
      (typeof args.max_chars === "number" &&
        Number.isSafeInteger(args.max_chars) &&
        args.max_chars > 0)) &&
    (error.message === `workspace '${workspace}' not found` ||
      error.message === `project '${project}' not found in workspace '${workspace}'` ||
      error.message === `page ${path} not found in resolved scope ${workspace}/${project}`)
  )
    throw new ToolFailure({ reason: "page_not_found" });
  const conditional =
    (create === true && expected === undefined) ||
    ((create === undefined || create === false) &&
      typeof expected === "string" &&
      expected.trim().length > 0);
  if (
    (name === "memory_write_page" || (name === "memory_delete_page" && expected !== undefined)) &&
    conditional &&
    error.code === -32600 &&
    isConflict(error.data) &&
    error.data.path === path
  )
    throw new ToolFailure({ reason: "precondition_failed" });
}

const decodeInitialized = Schema.decodeUnknownSync(Initialized);
const decodeToolResult = Schema.decodeUnknownSync(ToolResult);
function result(response: Response, id: number, body: string) {
  if (response.status !== 200 || Buffer.byteLength(response.text) > maxBytes)
    throw new Error("unavailable");
  const type = response.type?.split(";")[0]?.trim();
  let payload = response.text;
  if (type === "text/event-stream") {
    const events = payload
      .split(/\r?\n\r?\n/)
      .map((event) =>
        event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5))
          .join("\n"),
      )
      .filter((data) => data.trim());
    if (events.length !== 1 || !events[0]) throw new Error("unavailable");
    payload = events[0];
  } else if (type !== "application/json") throw new Error("unavailable");
  const message: unknown = JSON.parse(payload);
  if (
    !isEnvelope(message) ||
    message.id !== id ||
    Object.hasOwn(message, "method") ||
    Object.hasOwn(message, "result") === Object.hasOwn(message, "error")
  )
    throw new Error("unavailable");
  if (Object.hasOwn(message, "error")) {
    classifyToolError(body, message, type);
    throw new Error("unavailable");
  }
  return message.result;
}

// Stay below the pinned client's 600s idle timeout without overlapping requests.
function keepAlive(ping: () => Promise<unknown>, lifetime: AbortSignal, onFailure: () => void) {
  let timer: NodeJS.Timeout;
  const cancel = () => clearTimeout(timer);
  function schedule() {
    if (lifetime.aborted) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- The socket lifetime owns this unref'ed timer outside the Effect runtime.
    timer = setTimeout(() => {
      void check().catch(() => {
        lifetime.removeEventListener("abort", cancel);
        if (!lifetime.aborted) onFailure();
      });
    }, 300000);
    timer.unref();
  }
  async function check() {
    const response = await ping();
    if (
      !response ||
      typeof response !== "object" ||
      Array.isArray(response) ||
      Object.keys(response).length !== 0
    )
      throw new Error("unavailable");
    schedule();
  }
  lifetime.throwIfAborted();
  lifetime.addEventListener("abort", cancel, { once: true });
  schedule();
}

export async function initializeMcp(
  post: Post,
  token: Redacted.Redacted<string>,
  lifetime: AbortSignal,
  onFailure: () => void,
): Promise<Client> {
  let session: string | undefined;
  let version: string | undefined;
  let sequence = 0;
  async function send(method: string, params: unknown, signal: AbortSignal) {
    const id = method === "notifications/initialized" ? undefined : ++sequence;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (Buffer.byteLength(body) > maxBytes) throw new Error("unavailable");
    const timeout = new AbortController();
    const deadline = AbortSignal.any([signal, lifetime, timeout.signal]);
    deadline.throwIfAborted();
    // oxlint-disable-next-line effecttsgo/global-timers -- Release the request deadline immediately on socket shutdown or completion.
    const timer = setTimeout(() => timeout.abort(), 15000);
    timer.unref();
    const cancel = () => clearTimeout(timer);
    deadline.addEventListener("abort", cancel, { once: true });
    let response: Response;
    try {
      response = await post({
        body,
        signal: deadline,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer " + Redacted.value(token),
          ...(session ? { "mcp-session-id": session } : {}),
          ...(version ? { "mcp-protocol-version": version } : {}),
        },
      });
    } finally {
      cancel();
      deadline.removeEventListener("abort", cancel);
    }
    deadline.throwIfAborted();
    if (response.session !== undefined) {
      if (
        !/^[!-~]{1,256}$/.test(response.session) ||
        (method !== "initialize" && response.session !== session)
      )
        throw new Error("unavailable");
      session = response.session;
    }
    if (id !== undefined) return result(response, id, body);
    if (response.status !== 202 || response.text.length) throw new Error("unavailable");
    return undefined;
  }
  const initialized = await send(
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "ahrena-code", version: "1" },
    },
    lifetime,
  );
  version = decodeInitialized(initialized).protocolVersion;
  await send("notifications/initialized", {}, lifetime);
  keepAlive(() => send("ping", undefined, lifetime), lifetime, onFailure);
  return {
    callTool: async (name, args, signal) => {
      const response = await send("tools/call", { name, arguments: args }, signal);
      const decoded = decodeToolResult(response);
      if (decoded.content.some((item) => item.text.includes(Redacted.value(token))))
        throw new Error("unavailable");
      return { content: decoded.content.map(({ text, type }) => ({ type, text })) };
    },
  };
}

// The pinned server's own limits for one POST /hook/batch request.
const maxHookBatchItems = 256;
const maxHookBatchBytes = 10 * 1024 * 1024;

export function hookBatchBody(items: ReadonlyArray<HookBatchItem>): string | undefined {
  if (items.length > maxHookBatchItems) return undefined;
  let body: string;
  try {
    body = JSON.stringify(items.map(({ url, body }) => ({ url, body })));
  } catch {
    return undefined;
  }
  return Buffer.byteLength(body) > maxHookBatchBytes ? undefined : body;
}

const HookAck = Schema.Struct({
  accepted: Schema.Int,
  results: Schema.Array(
    Schema.Struct({ index: Schema.Int, outcome: Schema.Literals(hookOutcomes) }),
  ),
});
const decodeHookAck = Schema.decodeUnknownSync(Schema.fromJsonString(HookAck));

type HookPost = (request: {
  body: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}) => Promise<{
  readonly status: number;
  readonly type?: string | undefined;
  readonly text: string;
}>;

export function hookBatch(
  post: HookPost,
  token: Redacted.Redacted<string>,
  lifetime: AbortSignal,
): (body: string, count: number, signal: AbortSignal) => Promise<ReadonlyArray<HookOutcome>> {
  return async (body, count, signal) => {
    const deadline = AbortSignal.any([signal, lifetime, AbortSignal.timeout(15000)]);
    deadline.throwIfAborted();
    const response = await post({
      body,
      signal: deadline,
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: "Bearer " + Redacted.value(token),
      },
    });
    deadline.throwIfAborted();
    // A saturated server answers 429 with the items it acknowledged before shedding the rest.
    if (
      (response.status !== 200 && response.status !== 429) ||
      response.type?.split(";")[0]?.trim() !== "application/json" ||
      Buffer.byteLength(response.text) > maxBytes
    )
      throw new Error("unavailable");
    let ack: typeof HookAck.Type;
    try {
      ack = decodeHookAck(response.text);
    } catch {
      throw new Error("unavailable");
    }
    const outcomes: HookOutcome[] = Array.from({ length: count }, () => "unacknowledged");
    let previous = -1;
    for (const { index, outcome } of ack.results) {
      if (index <= previous || index >= count) throw new Error("unavailable");
      outcomes[index] = outcome;
      previous = index;
    }
    return outcomes;
  };
}
