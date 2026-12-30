import {
  IssueTrackerKind,
  issueTrackerBindingScopes,
  type IssueTrackerAccountId,
  type ProjectId,
} from "@t3tools/contracts";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";
import { IssueTrackerBindingsRepository } from "../persistence/IssueTrackerBindings.ts";
import type { Document } from "./knowledgeEvidence.ts";
import type { Cursor, Limited, Page } from "./knowledgeImport.ts";

export interface Reply {
  readonly status: number;
  readonly headers: ReadonlyMap<string, string>;
  readonly body: string;
}
export type Post = (body: string) => Effect.Effect<Reply, "unavailable" | "not_connected">;
export interface Connection {
  readonly account: string;
  readonly teams: readonly string[];
  readonly post: Post;
}
// The Linear key stays inside `post`: readers only ever see Linear's replies.
export class LinearKnowledge extends Context.Service<
  LinearKnowledge,
  {
    readonly connection: (
      projectId: ProjectId,
    ) => Effect.Effect<Connection | undefined, "unavailable">;
  }
>()("ahrena-code/ahrena/linearKnowledge") {}

const kinds = {
  issue: {
    connection: "issues",
    filter: "IssueFilter",
    fields: "id identifier title description createdAt creator { displayName }",
    teams: (teams: readonly string[]) => ({ team: { key: { in: teams } } }),
  },
  project: {
    connection: "projects",
    filter: "ProjectFilter",
    fields: "id name description content createdAt creator { displayName }",
    teams: (teams: readonly string[]) => ({ accessibleTeams: { some: { key: { in: teams } } } }),
  },
  comment: {
    connection: "comments",
    filter: "CommentFilter",
    fields: "id body createdAt user { displayName } issue { identifier }",
    teams: (teams: readonly string[]) => ({ issue: { team: { key: { in: teams } } } }),
  },
} as const;
type Kind = keyof typeof kinds;
const order: readonly Kind[] = ["issue", "project", "comment"];
const query = (kind: Kind) =>
  `query($last: Int!, $before: String, $filter: ${kinds[kind].filter}!) { organization { urlKey } items: ${kinds[kind].connection}(last: $last, before: $before, filter: $filter, orderBy: createdAt) { pageInfo { hasPreviousPage startCursor } nodes { ${kinds[kind].fields} } } }`;

const Person = Schema.optionalKey(Schema.NullOr(Schema.Struct({ displayName: Schema.String })));
const Node = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  identifier: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  content: Schema.optionalKey(Schema.NullOr(Schema.String)),
  body: Schema.optionalKey(Schema.String),
  creator: Person,
  user: Person,
  issue: Schema.optionalKey(Schema.NullOr(Schema.Struct({ identifier: Schema.String }))),
});
type Node = typeof Node.Type;
const Body = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          organization: Schema.NullOr(Schema.Struct({ urlKey: Schema.String })),
          items: Schema.NullOr(
            Schema.Struct({
              pageInfo: Schema.Struct({
                hasPreviousPage: Schema.Boolean,
                startCursor: Schema.NullOr(Schema.String),
              }),
              nodes: Schema.Array(Node),
            }),
          ),
        }),
      ),
    ),
    errors: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          extensions: Schema.optionalKey(
            Schema.Struct({ code: Schema.optionalKey(Schema.String) }),
          ),
        }),
      ),
    ),
  }),
);
const decodeBody = Schema.decodeUnknownOption(Body);
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const Last = Schema.Struct({ id: Schema.String, createdAt: Schema.String });
// Linear's continuation code plus the last item read, so a rejected code resumes after that item.
const Position = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.Literals(order),
    code: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
    last: Schema.NullOr(Last),
    workspace: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  }),
);
type Position = typeof Position.Type;
const decodePosition = Schema.decodeUnknownOption(Position);
const encodePosition = Schema.encodeSync(Position);
const start: Position = { kind: "issue", code: null, last: null, workspace: null };

// Linear's reset headers are epoch milliseconds. The exhausted budget decides; else wait a minute.
const rateLimit = (reply: Reply, decoded: Option.Option<typeof Body.Type>, now: number) => {
  const refused = Option.exists(
    decoded,
    (d) => d.errors?.some((e) => e.extensions?.code === "RATELIMITED") ?? false,
  );
  if (!refused && reply.status !== 429) return;
  const resets = ["requests", "complexity"].flatMap((budget) => {
    const reset = reply.headers.get(`x-ratelimit-${budget}-reset`) ?? "";
    return reply.headers.get(`x-ratelimit-${budget}-remaining`) === "0" && /^\d+$/u.test(reset)
      ? [Number(reset)]
      : [];
  });
  const until = resets.length ? Math.max(...resets) : now + 60_000;
  return { limit: "rate_limit", until: Math.max(until, now + 1000) } satisfies Limited;
};
const follows = (item: typeof Last.Type, last: Position["last"]) =>
  !last ||
  Date.parse(item.createdAt) > Date.parse(last.createdAt) ||
  (Date.parse(item.createdAt) === Date.parse(last.createdAt) && item.id > last.id);
const document = (kind: Kind, node: Node): Document => {
  const author = (node.creator ?? node.user)?.displayName ?? "unknown";
  const occurredAt = Date.parse(node.createdAt);
  if (kind === "issue")
    return {
      reference: node.identifier ?? node.id,
      author,
      occurredAt,
      text: [node.title, node.description].filter(Boolean).join("\n"),
    };
  if (kind === "project")
    return {
      reference: "project/" + node.id,
      author,
      occurredAt,
      text: [node.name, node.description, node.content].filter(Boolean).join("\n"),
    };
  return {
    reference: (node.issue?.identifier ?? "issue") + "/comment/" + node.id,
    author,
    occurredAt,
    text: node.body ?? "",
  };
};
// Newest first, as Linear lists by creation; anything else would make the walk skip items.
const newestFirst = (nodes: readonly Node[]) =>
  nodes.every(
    (node, i) => i === 0 || Date.parse(node.createdAt) <= Date.parse(nodes[i - 1]!.createdAt),
  );

export const linearReader = (connection: Connection, pageSize: number) => {
  const call = Effect.fnUntraced(function* (kind: Kind, variables: Record<string, unknown>) {
    const reply = yield* encodeRequest({
      query: query(kind),
      variables: { last: pageSize, ...variables },
    }).pipe(
      Effect.flatMap(connection.post),
      Effect.mapError(() => "unavailable" as const),
    );
    const decoded = decodeBody(reply.body);
    const limited = rateLimit(reply, decoded, yield* Clock.currentTimeMillis);
    if (limited) return yield* Effect.fail(limited);
    const data = Option.getOrUndefined(decoded)?.data;
    return reply.status === 200 && data?.items && data.organization
      ? { ok: true as const, items: data.items, workspace: data.organization.urlKey }
      : { ok: false as const, refused: reply.status !== 401 && reply.status !== 403 };
  });
  const fetch = Effect.fnUntraced(function* (position: Position) {
    const teams = kinds[position.kind].teams(connection.teams);
    if (position.code !== null) {
      const page = yield* call(position.kind, { before: position.code, filter: teams });
      if (page.ok) return { ...page, keyset: false };
      if (!page.refused) return yield* Effect.fail("unavailable" as const);
    }
    const since = position.last && { createdAt: { gte: position.last.createdAt } };
    const page = yield* call(position.kind, { filter: { ...teams, ...since } });
    if (!page.ok) return yield* Effect.fail("unavailable" as const);
    return { ...page, keyset: position.last !== null };
  });
  const read = Effect.fnUntraced(function* (position: Position) {
    const { items, workspace, keyset } = yield* fetch(position);
    if (
      (position.workspace !== null && workspace !== position.workspace) ||
      !newestFirst(items.nodes)
    )
      return yield* Effect.fail("unavailable" as const);
    let last = position.last;
    const documents: Document[] = [];
    for (const node of [...items.nodes].reverse()) {
      if (keyset && !follows(node, position.last)) continue;
      documents.push(document(position.kind, node));
      last = { id: node.id, createdAt: node.createdAt };
    }
    const code = keyset ? null : (items.pageInfo.startCursor ?? position.code);
    const following = order[order.indexOf(position.kind) + 1];
    const next: Position =
      items.pageInfo.hasPreviousPage || !following
        ? { kind: position.kind, code, last, workspace }
        : { kind: following, code: null, last: null, workspace };
    return {
      documents,
      complete: !items.pageInfo.hasPreviousPage && !following,
      next: encodePosition(next),
    } satisfies Page;
  });
  // Linear has no offset cursor; a number is the import's start.
  return (cursor: Cursor) =>
    typeof cursor === "number"
      ? read(start)
      : Option.match(decodePosition(cursor), {
          onNone: () => Effect.fail("unavailable" as const),
          onSome: read,
        });
};

const tracker = IssueTrackerKind.make("linear");
const LinearConfig = Config.String("AHRENA_CODE_LINEAR_API_URL").pipe(
  Config.withDefault("https://api.linear.app/graphql"),
);

export const layer = Layer.effect(
  LinearKnowledge,
  Effect.gen(function* () {
    const url = yield* LinearConfig.pipe(Effect.orDie);
    const http = yield* HttpClient.HttpClient;
    const host = yield* IssueTrackerHost.IssueTrackerHost;
    const bindings = yield* IssueTrackerBindingsRepository;
    // The issue tracker's own credential, read on each call so a key removed in Settings stops reads.
    const token = (account: IssueTrackerAccountId | null) =>
      host.credentials.get(tracker).pipe(
        Effect.provideService(IssueTrackerHost.IssueTrackerAccount, account),
        Effect.mapError(() => "unavailable" as const),
        Effect.map(Option.map((credential) => credential.token)),
      );
    return LinearKnowledge.of({
      connection: Effect.fn("LinearKnowledge.connection")(function* (projectId) {
        const binding = (yield* bindings
          .list(projectId)
          .pipe(Effect.mapError(() => "unavailable" as const))).get(projectId);
        if (binding?.tracker !== tracker) return;
        const account = binding.accountId ?? null;
        if (Option.isNone(yield* token(account))) return;
        const post: Post = Effect.fn("LinearKnowledge.post")(function* (body) {
          const key = yield* token(account);
          if (Option.isNone(key)) return yield* Effect.fail("not_connected" as const);
          return yield* http
            .execute(
              HttpClientRequest.post(url).pipe(
                HttpClientRequest.setHeader("authorization", key.value),
                HttpClientRequest.bodyText(body, "application/json"),
              ),
            )
            .pipe(
              Effect.flatMap((response) =>
                Effect.map(response.text, (text) => ({
                  status: response.status,
                  headers: new Map(Object.entries(response.headers)),
                  body: text,
                })),
              ),
              Effect.timeout(Duration.seconds(10)),
              Effect.mapError(() => "unavailable" as const),
            );
        });
        return {
          account: account ?? "default",
          teams: issueTrackerBindingScopes(binding).map((team) => team.trim().toUpperCase()),
          post,
        };
      }),
    });
  }),
);
