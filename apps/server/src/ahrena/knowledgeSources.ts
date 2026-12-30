// oxlint-disable effecttsgo/node-builtin-import -- Fixed read-only CLI arguments and file handle identity checks.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { knowledgeSourceNames, ProjectId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { importClaudeMemory } from "./claudeMemoryImport.ts";
import {
  discoverClaudeMemory,
  resolveClaudeBinding,
  sameCandidate,
  type ClaudeMemoryCandidate,
  type ClaudeMemoryHomes,
} from "./claudeMemoryBinding.ts";
import { gh, githubReader, type Gh, type GitHubSource } from "./githubKnowledge.ts";
import { digest, type Document } from "./knowledgeEvidence.ts";
import { linearReader, type LinearKnowledge } from "./linearKnowledge.ts";
import {
  grantStatus,
  originOf,
  type Cursor,
  type Selection,
  type Source,
  type SourceLimits,
} from "./knowledgeImport.ts";

export interface Context {
  readonly root: string;
  readonly projectId: ProjectId;
  readonly bindings: string;
  readonly projections?: ProjectionStoreV2["Service"];
  readonly linear?: LinearKnowledge["Service"];
  // Claude Code memory is discovered in these homes, never read from `bindings`.
  readonly claude?: ClaudeMemoryHomes;
}
const bindings = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        projectId: Schema.String,
        root: Schema.String,
        source: Schema.String,
        account: Schema.NonEmptyString,
        directory: Schema.NonEmptyString,
      }),
    ),
  ),
);
const run = NodeUtil.promisify(NodeChildProcess.execFile);
const unavailable = () => "unavailable" as const;
const readBatch =
  (read: (cursor: number) => Promise<{ documents: Document[]; complete: boolean }>) =>
  (cursor: Cursor) =>
    typeof cursor === "number"
      ? Effect.tryPromise({ try: () => read(cursor), catch: unavailable })
      : Effect.fail(unavailable());
const local = (identity: string, read: Source["read"]): Source => ({
  identity,
  read,
  account: null,
  directory: null,
});
const batchSize = 10;
async function git(root: string, cursor: number) {
  const options = {
    cwd: root,
    timeout: 10000,
    maxBuffer: 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
    },
  };
  const args = ["--no-pager", "--no-replace-objects", "-c", "core.fsmonitor=false"];
  if ((await run("git", [...args, "rev-parse", "--show-toplevel"], options)).stdout.trim() !== root)
    throw new Error();
  const { stdout } = await run(
    "git",
    [
      ...args,
      "log",
      "--no-show-signature",
      "--no-notes",
      "--format=%H%x00%at%x00%an%x00%B",
      "-z",
      "--max-count=10",
      "--skip=" + cursor,
      "HEAD",
      "--",
    ],
    options,
  );
  const parts = stdout.split("\0");
  const documents: Document[] = [];
  for (let i = 0; i + 3 < parts.length; i += 4) {
    const [reference, time, author, text] = parts.slice(i, i + 4);
    if (
      !reference ||
      !author ||
      !time ||
      text === undefined ||
      !/^([a-f0-9]{40}|[a-f0-9]{64})$/u.test(reference)
    )
      throw new Error();
    documents.push({ reference, author, text, occurredAt: Number(time) * 1000 });
  }
  return { documents, complete: documents.length < batchSize };
}
async function adr(root: string, cursor: number) {
  const directory = NodePath.join(root, "docs", "adr");
  if ((await NodeFSP.realpath(directory)) !== directory) throw new Error();
  const names = (await NodeFSP.readdir(directory))
    .filter((name) => /^[\w-]+\.md$/iu.test(name))
    .sort();
  const documents: Document[] = [];
  for (const name of names.slice(cursor, cursor + batchSize)) {
    const file = NodePath.join(directory, name);
    const info = await NodeFSP.lstat(file);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > 65536 ||
      (await NodeFSP.realpath(file)) !== file
    )
      throw new Error();
    const handle = await NodeFSP.open(
      file,
      NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NONBLOCK,
    );
    try {
      const opened = await handle.stat();
      if (
        opened.dev !== info.dev ||
        opened.ino !== info.ino ||
        opened.nlink !== 1 ||
        (await NodeFSP.realpath(file)) !== file
      )
        throw new Error();
      const bytes = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(bytes);
      const text = bytes.toString("utf8", 0, bytesRead).replace(/^# +(.+)$/mu, "ADR: $1");
      documents.push({
        reference: name,
        author: "unknown",
        text,
        occurredAt: Math.trunc(info.mtimeMs),
      });
    } finally {
      await handle.close();
    }
  }
  return { documents, complete: cursor + documents.length >= names.length };
}

export interface SourceScope {
  readonly account: string | null;
  readonly directory: string | null;
}
// Credentials stay where the server already holds them: bindings, the gh login, local files.
export interface KnowledgeSourceProvider {
  readonly limits: SourceLimits;
  readonly scopes: (
    ctx: Context,
  ) => Effect.Effect<readonly SourceScope[], "unavailable" | "not_connected">;
  readonly open: (
    ctx: Context,
    scope: SourceScope,
  ) => Effect.Effect<Source | undefined, "unavailable">;
}
export const connect = Effect.fn("KnowledgeImport.connect")(function* (
  provider: KnowledgeSourceProvider,
  ctx: Context,
) {
  const [scope, ...others] = yield* provider.scopes(ctx);
  if (!scope || others.length) return;
  const source = yield* provider.open(ctx, scope);
  return source && { ...source, limits: provider.limits };
});

const attempt = <A>(open: () => Promise<A | undefined>) =>
  Effect.tryPromise({ try: open, catch: unavailable });
const rootIdentity = async (root: string) => {
  if (!NodePath.isAbsolute(root) || (await NodeFSP.realpath(root)) !== root) return;
  const info = await NodeFSP.stat(root);
  return digest(root, info.dev, info.ino);
};
const workspace: KnowledgeSourceProvider["scopes"] = () =>
  Effect.succeed([{ account: null, directory: null }]);
const bound =
  (source: Selection["source"]): KnowledgeSourceProvider["scopes"] =>
  ({ bindings: raw, projectId, root }) =>
    Effect.try({ try: () => bindings(raw), catch: unavailable }).pipe(
      Effect.map((configured) => {
        const candidates = configured.filter(
          (b) => b.projectId === projectId && b.source === source,
        );
        return candidates.every((b) => b.root === root)
          ? candidates.map(({ account, directory }) => ({ account, directory }))
          : [];
      }),
    );
const tenPerPage = { pageSize: batchSize, readsPerRun: null };

const ahrena: KnowledgeSourceProvider = {
  limits: { pageSize: 24, readsPerRun: null },
  scopes: (ctx) => (ctx.projections ? workspace(ctx) : Effect.succeed([])),
  open: Effect.fnUntraced(function* ({ projectId, root, projections }) {
    if (!projections) return;
    // Keep only thread IDs for the job. Reopening after cancellation rebuilds the same
    // ordered keys regardless of activity, archival or the removal of other threads.
    const index = yield* Effect.cached(
      Effect.gen(function* () {
        const snapshot = yield* projections.getShellSnapshot({ projectId });
        const rows = [...snapshot.threads, ...snapshot.archivedThreads]
          .filter((thread) => thread.projectId === projectId)
          .map(({ id }) => ({ id, slot: Number.parseInt(digest(id).slice(0, 8), 16) }))
          .sort((a, b) => a.slot - b.slot);
        if (rows.some((row, i) => row.slot === rows[i - 1]?.slot))
          return yield* Effect.fail(unavailable());
        return rows;
      }),
    );
    return local(
      root,
      Effect.fnUntraced(function* (cursor: Cursor) {
        if (typeof cursor !== "number") return yield* Effect.fail(unavailable());
        // The durable cursor is a safe integer: 32 bits for the thread and 21 for
        // the next timeline position. Reject collisions and overflow rather than skip data.
        const stride = 2 ** 21;
        const rows = yield* index;
        const slot = Math.floor(cursor / stride);
        const thread = rows.find((row) => row.slot >= slot);
        if (!thread) return { documents: [], complete: true };
        const start = thread.slot === slot ? cursor % stride : 0;
        const nextThread = Math.min(Number.MAX_SAFE_INTEGER, (thread.slot + 1) * stride);
        const current = yield* projections.findThread(thread.id);
        if (!current || current.projectId !== projectId || current.deletedAt !== null)
          return { documents: [], consumed: nextThread - cursor, complete: thread === rows.at(-1) };
        const page = yield* projections.getTimelinePage(thread.id, {
          view: "messages",
          afterPosition: start - 1,
          limit: 24,
        });
        const ids = page.items.flatMap(({ item, sourceThreadId, visibility }) =>
          visibility === "local" &&
          sourceThreadId === thread.id &&
          (item.type === "user_message" || item.type === "assistant_message")
            ? [item.messageId]
            : [],
        );
        const messages = yield* projections.getMessagesById(thread.id, ids);
        const latest = yield* projections.findThread(thread.id);
        if (!latest || latest.projectId !== projectId || latest.deletedAt !== null)
          return yield* Effect.fail(unavailable());
        const documents = Array.from(messages.values())
          .filter(
            (m) =>
              m.threadId === thread.id &&
              m.role !== "system" &&
              !m.workflowScript &&
              !m.notification &&
              !m.streaming &&
              !m.senderThreadId &&
              !m.linkedSender &&
              !m.delegatedCompletion,
          )
          .map((m) => ({
            reference: m.id,
            occurredAt: DateTime.toEpochMillis(m.createdAt),
            author: m.role,
            text: m.text,
          }));
        const position = (page.items.at(-1)?.position ?? -1) + 1;
        if (page.hasMore && (position <= start || position >= stride))
          return yield* Effect.fail(unavailable());
        const complete = !page.hasMore && thread === rows.at(-1);
        const next = page.hasMore ? thread.slot * stride + position : nextThread;
        return { documents, consumed: next - cursor, complete };
      }, Effect.mapError(unavailable)),
    );
  }),
};
const repository = (
  read: (root: string, cursor: number) => Promise<{ documents: Document[]; complete: boolean }>,
): KnowledgeSourceProvider => ({
  limits: tenPerPage,
  scopes: workspace,
  open: ({ root }) =>
    attempt(async () => {
      const identity = await rootIdentity(root);
      if (identity)
        return local(
          identity,
          readBatch((cursor) => read(root, cursor)),
        );
    }),
});
export const github = (source: GitHubSource, api: Gh = gh): KnowledgeSourceProvider => ({
  limits: tenPerPage,
  scopes: bound(source),
  open: ({ root }, { account, directory }) =>
    attempt(async () => {
      const identity = await rootIdentity(root);
      if (
        !identity ||
        !account ||
        !directory ||
        !/^[\w-]+\/[\w.-]+$/u.test(directory) ||
        directory.endsWith("/..") ||
        directory.endsWith("/.")
      )
        return;
      return {
        identity,
        account,
        directory,
        read: githubReader(source, account, directory, batchSize, api),
      };
    }),
});
const claudeCandidates = ({ root, claude }: Context) =>
  claude
    ? Effect.tryPromise({ try: () => discoverClaudeMemory(root, claude), catch: unavailable }).pipe(
        Effect.map((found) => {
          const { choice } = claude;
          return choice ? found.filter((candidate) => sameCandidate(candidate, choice)) : found;
        }),
      )
    : Effect.succeed([]);
const memory = (
  scopes: KnowledgeSourceProvider["scopes"],
  owns: (ctx: Context, account: string, directory: string) => Promise<boolean>,
): KnowledgeSourceProvider => ({
  limits: tenPerPage,
  scopes,
  open: (ctx, { account, directory }) =>
    attempt(async () => {
      const { root, projectId } = ctx;
      const identity = await rootIdentity(root);
      if (
        !identity ||
        !account ||
        !directory ||
        !NodePath.isAbsolute(directory) ||
        !(await owns(ctx, account, directory)) ||
        (await NodeFSP.realpath(directory)) !== directory
      )
        return;
      const dir = await NodeFSP.lstat(directory);
      if (!dir.isDirectory()) return;
      return {
        identity: digest(identity, dir.dev, dir.ino),
        account,
        directory,
        read: readBatch(async (cursor) => {
          const result = await importClaudeMemory(
            { instanceId: digest(account), projectId },
            directory,
          );
          if (!result.complete) throw new Error();
          const entries = Array.from(result.entries.values());
          const documents: Document[] = [];
          for (const entry of entries.slice(cursor, cursor + batchSize)) {
            const stat = await NodeFSP.lstat(entry.sourcePath);
            documents.push({
              reference: entry.sourcePath,
              author: account,
              occurredAt: Math.trunc(stat.mtimeMs),
              text: entry.content,
            });
          }
          return { documents, complete: cursor + documents.length >= entries.length };
        }),
      };
    }),
});
const claude = memory(
  (ctx) => claudeCandidates(ctx),
  async ({ root, claude: homes }, account, directory) =>
    !!homes &&
    (await discoverClaudeMemory(root, homes)).some((candidate) =>
      sameCandidate(candidate, { account, directory }),
    ),
);
const codex = memory(
  bound("codex"),
  async ({ bindings: raw }, _account, directory) =>
    bindings(raw).filter((b) => b.directory === directory).length === 1,
);

const linearConnection = ({ linear, projectId }: Context) =>
  linear ? linear.connection(projectId) : Effect.undefined;
// A project reads the Linear teams it is bound to in Settings, with that binding's key.
export const linear: KnowledgeSourceProvider = {
  limits: tenPerPage,
  scopes: (ctx) =>
    linearConnection(ctx).pipe(
      Effect.flatMap((connection) =>
        connection
          ? Effect.succeed([{ account: connection.account, directory: connection.teams.join(",") }])
          : Effect.fail("not_connected" as const),
      ),
    ),
  open: Effect.fnUntraced(function* (ctx, { account, directory }) {
    const connection = yield* linearConnection(ctx);
    const identity = yield* attempt(() => rootIdentity(ctx.root));
    if (
      !connection ||
      !identity ||
      connection.account !== account ||
      connection.teams.join(",") !== directory
    )
      return;
    return { identity, account, directory, read: linearReader(connection, batchSize) };
  }),
};

export const providers: Record<(typeof knowledgeSourceNames)[number], KnowledgeSourceProvider> = {
  ahrena,
  git: repository(git),
  adr: repository(adr),
  "github-issue": github("github-issue"),
  "github-pr": github("github-pr"),
  "github-discussion": github("github-discussion"),
  linear,
  claude,
  codex,
};
export const resolveSource = Effect.fn("KnowledgeImport.resolve")(function* (
  ctx: Context,
  source: Selection["source"],
) {
  return yield* connect(providers[source], ctx).pipe(
    Effect.catchIf(
      (error) => error === "unavailable",
      () => Effect.undefined,
    ),
  );
});

// Claude Code memory resolves to one source: the one picked, the only one found, or the one the
// person confirmed. A session passes `confirmedOnly`, so it never reads an unconfirmed directory.
export const resolveClaudeMemory = Effect.fn("KnowledgeImport.resolveClaude")(function* (
  ctx: Context,
  grants: {
    readonly store: Parameters<typeof grantStatus>[0];
    readonly environmentId: string;
  },
  options: { readonly confirmedOnly: boolean; readonly choice?: ClaudeMemoryCandidate },
) {
  const homes = ctx.claude;
  if (!homes) return;
  const { choice: _picked, ...found } = homes;
  const candidates = yield* claudeCandidates({ ...ctx, claude: found });
  return yield* resolveClaudeBinding({
    candidates,
    confirmedOnly: options.confirmedOnly,
    ...(options.choice ? { choice: options.choice } : {}),
    open: (choice) => resolveSource({ ...ctx, claude: { ...homes, choice } }, "claude"),
    // A revoked grant still binds its source: what it imported stays readable.
    confirmed: (source) =>
      grantStatus(grants.store, grants.environmentId, ctx.projectId, "claude", source).pipe(
        Effect.map((status) => status !== undefined),
      ),
  });
});

// Every discovered directory, marked bound when the person's grant on it is active. No contents.
export const listClaudeMemory = Effect.fn("KnowledgeImport.listClaude")(function* (
  ctx: Context,
  grants: {
    readonly store: Parameters<typeof grantStatus>[0];
    readonly environmentId: string;
  },
) {
  const homes = ctx.claude;
  if (!homes) return [];
  const { choice: _picked, ...found } = homes;
  const candidates = yield* claudeCandidates({ ...ctx, claude: found });
  return yield* Effect.forEach(candidates, (candidate) =>
    Effect.gen(function* () {
      const source = yield* resolveSource(
        { ...ctx, claude: { ...found, choice: candidate } },
        "claude",
      ).pipe(Effect.orElseSucceed(() => undefined));
      const state = source
        ? yield* grants.store.progress({
            environmentId: grants.environmentId,
            projectId: ctx.projectId,
            source: "claude",
            origin: originOf(source),
          })
        : undefined;
      return state && state.status !== "revoked"
        ? { ...candidate, bound: true, grantId: state.grantId }
        : { ...candidate, bound: false };
    }),
  );
});

/** A session's Claude source: a revoked binding keeps its imported entries and imports nothing new. */
export const claudeSessionSource = Effect.fn("KnowledgeImport.claudeSession")(function* (
  ctx: Context,
  grants: Parameters<typeof resolveClaudeMemory>[1],
) {
  const bound = yield* resolveClaudeMemory(ctx, grants, { confirmedOnly: true });
  if (!bound?.directory) return;
  const status = yield* grantStatus(
    grants.store,
    grants.environmentId,
    ctx.projectId,
    "claude",
    bound,
  );
  return {
    kind: "claude" as const,
    projectId: ctx.projectId,
    directory: bound.directory,
    ...(status === "revoked" ? { importsStopped: true as const } : {}),
  };
});
