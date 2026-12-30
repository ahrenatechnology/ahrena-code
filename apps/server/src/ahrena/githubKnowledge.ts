// oxlint-disable-next-line effecttsgo/node-builtin-import -- gh holds the server's GitHub login; arguments are fixed.
import * as NodeChildProcess from "node:child_process";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Document } from "./knowledgeEvidence.ts";
import type { Cursor, Limited, Page } from "./knowledgeImport.ts";

export type GitHubSource = "github-issue" | "github-pr" | "github-discussion";
export type Gh = (args: readonly string[]) => Effect.Effect<string, "unavailable">;

// gh exits non-zero on an HTTP or GraphQL error yet still prints the reply, whose status decides.
export const gh: Gh = (args) =>
  Effect.callback<string, "unavailable">((resume) => {
    const child = NodeChildProcess.execFile(
      "gh",
      [...args],
      { timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
      (_error, stdout) => resume(stdout ? Effect.succeed(stdout) : Effect.fail("unavailable")),
    );
    return Effect.sync(() => void child.kill());
  });

const kinds = {
  "github-issue": { connection: "issues", search: "is:issue ", type: "ISSUE", node: "Issue" },
  "github-pr": { connection: "pullRequests", search: "is:pr ", type: "ISSUE", node: "PullRequest" },
  "github-discussion": {
    connection: "discussions",
    search: "",
    type: "DISCUSSION",
    node: "Discussion",
  },
} as const;
const fields = "number title body createdAt author { login }";
const page = "pageInfo { hasNextPage endCursor } edges { cursor node { ";
const listQuery = (connection: string) =>
  `query($owner: String!, $name: String!, $first: Int!, $after: String) { viewer { login } repository(owner: $owner, name: $name) { items: ${connection}(first: $first, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) { ${page}${fields} } } } } }`;
const searchQuery = (type: string, node: string) =>
  `query($q: String!, $first: Int!) { viewer { login } items: search(query: $q, type: ${type}, first: $first) { ${page}... on ${node} { ${fields} } } } } }`;

const Connection = Schema.Struct({
  pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) }),
  edges: Schema.Array(
    Schema.Struct({
      cursor: Schema.String,
      node: Schema.NullOr(
        Schema.Struct({
          number: Schema.Int,
          title: Schema.String,
          body: Schema.String,
          createdAt: Schema.String,
          author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
        }),
      ),
    }),
  ),
});
const Body = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          viewer: Schema.Struct({ login: Schema.String }),
          repository: Schema.optionalKey(
            Schema.NullOr(Schema.Struct({ items: Schema.NullOr(Connection) })),
          ),
          items: Schema.optionalKey(Schema.NullOr(Connection)),
        }),
      ),
    ),
    errors: Schema.optionalKey(
      Schema.Array(Schema.Struct({ type: Schema.optionalKey(Schema.String) })),
    ),
    message: Schema.optionalKey(Schema.String),
  }),
);
const decodeBody = Schema.decodeUnknownOption(Body);
const Last = Schema.Struct({ number: Schema.Int, createdAt: Schema.String });
// GitHub's continuation code plus the last item read, so a rejected code resumes after that item.
const Position = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
    last: Schema.NullOr(Last),
  }),
);
type Position = typeof Position.Type;
const decodePosition = Schema.decodeUnknownOption(Position);
const encodePosition = Schema.encodeSync(Position);
const start: Position = { code: null, last: null };

interface Http {
  readonly status: number;
  readonly headers: ReadonlyMap<string, string>;
  readonly body: string;
}
const parse = (stdout: string): Http | undefined => {
  const split = /\r?\n\r?\n/u.exec(stdout);
  const [statusLine, ...lines] = stdout.slice(0, split?.index ?? 0).split(/\r?\n/u);
  const status = /^HTTP\/[\d.]+ (\d{3})\b/u.exec(statusLine ?? "")?.[1];
  if (!split || !status) return;
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { status: Number(status), headers, body: stdout.slice(split.index + split[0].length) };
};
const seconds = (value: string | undefined) =>
  value !== undefined && /^\d+$/u.test(value) ? Number(value) * 1000 : undefined;
// GitHub's documented order: retry-after, then the primary reset, else wait at least a minute.
const rateLimit = (
  reply: Http,
  decoded: Option.Option<typeof Body.Type>,
  now: number,
): Limited | undefined => {
  const graphql = Option.exists(
    decoded,
    (d) => d.errors?.some((e) => e.type === "RATE_LIMITED") ?? false,
  );
  const exhausted = reply.headers.get("x-ratelimit-remaining") === "0";
  const message = Option.exists(decoded, (d) => /rate limit/iu.test(d.message ?? ""));
  if (
    !graphql &&
    reply.status !== 429 &&
    !(reply.status === 403 && (exhausted || message || reply.headers.has("retry-after")))
  )
    return;
  const retry = seconds(reply.headers.get("retry-after"));
  const reset = seconds(reply.headers.get("x-ratelimit-reset"));
  const until =
    retry !== undefined ? now + retry : exhausted && reset !== undefined ? reset : now + 60_000;
  return { limit: "rate_limit", until: Math.max(until, now + 1000) };
};
const follows = (item: typeof Last.Type, last: Position["last"]) =>
  !last ||
  Date.parse(item.createdAt) > Date.parse(last.createdAt) ||
  (Date.parse(item.createdAt) === Date.parse(last.createdAt) && item.number > last.number);

export const githubReader = (
  source: GitHubSource,
  account: string,
  directory: string,
  pageSize: number,
  api: Gh,
) => {
  const kind = kinds[source];
  const [owner = "", name = ""] = directory.split("/");
  const call = Effect.fnUntraced(function* (query: string, variables: Record<string, string>) {
    const args = [
      "api",
      "graphql",
      "--hostname",
      "github.com",
      "--include",
      "-f",
      "query=" + query,
    ];
    for (const [key, value] of Object.entries(variables)) args.push("-f", key + "=" + value);
    args.push("-F", "first=" + pageSize);
    const reply = parse(yield* api(args));
    if (!reply) return yield* Effect.fail("unavailable" as const);
    const decoded = decodeBody(reply.body);
    const limited = rateLimit(reply, decoded, yield* Clock.currentTimeMillis);
    if (limited) return yield* Effect.fail(limited);
    if (reply.status !== 200 || Option.isNone(decoded))
      return yield* Effect.fail("unavailable" as const);
    return decoded.value;
  });
  const fetch = Effect.fnUntraced(function* (position: Position, search: boolean) {
    if (!search) {
      const reply = yield* call(listQuery(kind.connection), {
        owner,
        name,
        ...(position.code === null ? {} : { after: position.code }),
      });
      if (!reply.errors?.some((e) => e.type === "INVALID_CURSOR_ARGUMENTS"))
        return { reply, search };
    }
    const reply = yield* call(searchQuery(kind.type, kind.node), {
      q:
        `repo:${directory} ${kind.search}sort:created-asc` +
        (position.last ? " created:>=" + position.last.createdAt : ""),
    });
    return { reply, search: true };
  });
  const read = Effect.fnUntraced(function* (position: Position, resumeBySearch: boolean) {
    const { reply, search } = yield* fetch(position, resumeBySearch);
    const items = search ? reply.data?.items : reply.data?.repository?.items;
    if (
      reply.data?.viewer.login !== account ||
      !items ||
      (reply.errors?.length && !items.edges.length)
    )
      return yield* Effect.fail("unavailable" as const);
    let last = position.last;
    const documents: Document[] = [];
    const skipped: { reference: string; limit: "permission" }[] = [];
    for (const { cursor, node } of items.edges) {
      if (!node) {
        skipped.push({
          reference: `${directory}/${kind.connection}/${cursor}`,
          limit: "permission",
        });
        continue;
      }
      const document = {
        reference: String(node.number),
        author: node.author?.login ?? "unknown",
        occurredAt: Date.parse(node.createdAt),
        text: node.title + "\n" + node.body,
      };
      if (search && !follows(node, position.last)) continue;
      documents.push(document);
      last = { number: node.number, createdAt: node.createdAt };
    }
    const code = search ? null : (items.pageInfo.endCursor ?? position.code);
    return {
      documents,
      complete: !items.pageInfo.hasNextPage,
      next: encodePosition({ code, last }),
      ...(skipped.length ? { skipped } : {}),
    } satisfies Page;
  });
  // An offset cursor predates this reader; the store's fingerprints absorb a restart from the top.
  return (cursor: Cursor) =>
    typeof cursor === "number"
      ? read(start, false)
      : Option.match(decodePosition(cursor), {
          onNone: () => Effect.fail("unavailable" as const),
          onSome: (position) => read(position, position.code === null && position.last !== null),
        });
};
