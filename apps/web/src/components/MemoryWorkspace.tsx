import { KnowledgeImport } from "./KnowledgeImport";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { randomUUID } from "../lib/utils";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadShell } from "../state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { createContext, useContext, useId, useState, useEffect, useRef } from "react";
import { useGT } from "gt-react";
import type { OwnedMemoryRequest, OwnedMemoryResult } from "@t3tools/contracts";
import { useEnvironmentSpeechInput } from "../speech/useEnvironmentSpeechInput";
import { MicIcon, BookOpenIcon, PlusIcon, ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import {
  reportMemoryFailure,
  useMemory,
  useMemoryProjects,
  type MemoryScope,
} from "../state/memory";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "./ui/select";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { useNavigateToMainApp } from "./sidebar/mainAppLocation";

type Request = ReturnType<typeof useMemory>["request"];
type Action = OwnedMemoryRequest["action"];
type Page = Extract<OwnedMemoryResult, { status: "page" }>;
type Preview = Extract<OwnedMemoryResult, { status: "preview" }>;
type Mode = "create" | "edit" | "read" | "compare" | "delete" | "import" | "preview";
type Editor = { mode: Mode; page?: Page };
function scopeKey(scope: MemoryScope) {
  return JSON.stringify([scope.environmentId, scope.id]);
}

export function MemoryWorkspace() {
  const gt = useGT();
  const back = useNavigateToMainApp();
  const projects = useMemoryProjects();
  const [key, select] = useState<string | null>(null);
  const project = key === null ? projects[0] : projects.find((p) => scopeKey(p) === key);
  return (
    <main className="min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both bg-background text-sm">
      <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-8">
        <header className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" aria-label={gt`Back`} onClick={() => void back()}>
            <ArrowLeftIcon />
          </Button>
          <h1 className="grow text-xl font-semibold">{gt`Memory`}</h1>
          <Select value={project ? scopeKey(project) : null} onValueChange={select}>
            <SelectTrigger aria-label={gt`Project`}>
              <SelectValue placeholder={gt`Project`}>
                {() => (project ? `${project.title} · ${project.label}` : gt`Project`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map((p) => (
                <SelectItem key={scopeKey(p)} value={scopeKey(p)}>
                  {p.title} · {p.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </header>
        {project ? (
          <ProjectMemory key={scopeKey(project)} project={project} />
        ) : (
          <p>{gt`Select a project to open memory.`}</p>
        )}
      </div>
    </main>
  );
}

type MemoryProject = ReturnType<typeof useMemoryProjects>[number];
const ProjectContext = createContext<MemoryProject | null>(null);
function ProjectMemory({ project }: { project: MemoryProject }) {
  const gt = useGT();
  const { allowed, connected, request, session } = useMemory(project);
  if (!connected) return <p role="alert">{gt`The memory service is unavailable.`}</p>;
  if (!allowed) return <p role="alert">{gt`Read only. Memory requires write access.`}</p>;
  return (
    <ProjectContext value={project}>
      <MemorySession key={session} request={request} />
    </ProjectContext>
  );
}
async function boundedRequest(request: Request, action: Action) {
  const controller = new AbortController();
  const deadline = Promise.withResolvers<null>();
  const timer = window.setTimeout(() => {
    deadline.resolve(null);
    controller.abort();
    reportMemoryFailure(action.kind, "timeout");
  }, 10000);
  try {
    return await Promise.race([request(action, controller.signal), deadline.promise]);
  } catch {
    if (!controller.signal.aborted) reportMemoryFailure(action.kind, "exception");
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function MemorySession({ request }: { request: Request }) {
  const gt = useGT();
  const [attempt, retry] = useState(0);
  const [blocked, block] = useState(false);
  const deny = useStableCallback(() => block(true));
  if (blocked)
    return (
      <div role="alert">
        {gt`Access denied`}{" "}
        <Button
          onClick={() => {
            block(false);
            retry(attempt + 1);
          }}
        >{gt`Retry`}</Button>
      </div>
    );
  return <Workspace key={attempt} request={request} denied={deny} />;
}

function Workspace({ request, denied }: { request: Request; denied: () => void }) {
  const gt = useGT();
  const project = useContext(ProjectContext);
  const [importing, setImporting] = useState(false);
  const [tab, choose] = useState(0);
  const [query, search] = useState("");
  const [refresh, reload] = useState(0);
  const [editor, open] = useState<Editor | null>(null);
  const [responseState, setResult] = useState<{ key: string; value: OwnedMemoryResult | null }>();
  const [counts, summary] = useState<{
    generation: number;
    data: Extract<OwnedMemoryResult, { status: "overview" }> | undefined;
  }>();

  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [anchor, focusNode] = useState("");
  const readSequence = useRef(0);
  const [reviewState, setReview] = useState<
    "pending" | "saved" | "rejected" | "conflict" | "duplicate" | "unknown" | null
  >(null);
  const [previous, remember] = useState(() => new Map<string, Page>());
  const [expanded, expand] = useState(false);
  const [overviewRetry, retryOverview] = useState(0);
  const generation = refresh + overviewRetry;
  const overview = counts?.generation === generation ? counts.data : undefined;
  const resultKey = JSON.stringify([tab, anchor, query, refresh]);
  const result = responseState?.key === resultKey ? responseState.value : undefined;
  const input = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the search shortcut only while the workspace is open
  useEffect(() => {
    if (tab >= 3 || importing) return;
    const view = input.current?.ownerDocument.defaultView;
    const focusSearch = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented ||
        editor ||
        (event.target instanceof HTMLElement &&
          event.target.closest("input,textarea,[contenteditable=true],[role=dialog]"))
      )
        return;
      event.preventDefault();
      input.current?.focus();
    };
    view?.addEventListener("keydown", focusSearch);
    return () => view?.removeEventListener("keydown", focusSearch);
  }, [editor, tab, importing]);
  const labels = [gt`Overview`, gt`Pages`, gt`Graph`, gt`Activity`, gt`Review`];
  const unavailable = gt`The memory service is unavailable.`;
  async function review(revision: string, decision: "accept" | "reject") {
    setReview("pending");
    const response = await boundedRequest(request, { kind: "review", revision, decision });
    if (response?.status === "denied") {
      denied();
      return;
    }
    if (response?.status === "conflict" || response?.status === "missing") {
      setReview("conflict");
      return;
    }
    if (response?.status === "duplicate") {
      setReview("duplicate");
      return;
    }
    setReview(
      response?.status === "saved" || response?.status === "rejected" ? response.status : "unknown",
    );
    // A lost reply may hide a committed decision. Remount the list before enabling another write.
    reload((n) => n + 1);
  }
  const run = async (action: Action) => {
    const response = await request(action);
    if (response?.status === "denied") denied();
    return response;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the project list with server search and navigation
  useEffect(() => {
    let active = true;

    if (tab >= 3) return;
    const load = async () => {
      const term = query.trim();
      const response = await boundedRequest(
        request,
        tab === 2 && anchor
          ? { kind: "relations", path: anchor }
          : term
            ? { kind: "search", query: term }
            : { kind: "pages" },
      );
      if (!active) return;
      if (response?.status === "denied") denied();
      else setResult({ key: resultKey, value: response });
    };
    const timer = window.setTimeout(() => void load(), query ? 200 : 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [request, query, tab, anchor, resultKey, denied]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh server counts after writes
  useEffect(() => {
    let active = true;
    void boundedRequest(request, { kind: "overview" }).then((r) => {
      if (active) {
        if (r?.status === "denied") denied();
        summary({ generation, data: r?.status === "overview" ? r : undefined });
      }
    });
    return () => {
      active = false;
    };
  }, [request, generation, denied]);
  async function read(path: string) {
    const sequence = ++readSequence.current;
    wait(true);
    fail("");
    const page = await boundedRequest(request, { kind: "page", path });
    if (readSequence.current !== sequence) return;
    if (page?.status === "denied") {
      denied();
      return;
    }
    if (page?.status === "page" && page.path === path) open({ mode: "read", page });
    else fail(page?.status === "missing" ? gt`Page not found` : unavailable);
    wait(false);
  }
  const ready = result?.status === "hits" || result?.status === "relations";
  if (importing && project)
    return (
      <KnowledgeImport
        scope={scopeKey(project)}
        project={project}
        run={(action) => boundedRequest(request, action)}
        denied={denied}
        close={() => setImporting(false)}
      />
    );
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!ready || busy} onClick={() => open({ mode: "create" })}>
          <PlusIcon />
          {gt`New page`}
        </Button>
        <Button
          disabled={!ready || busy}
          variant="outline"
          onClick={() => open({ mode: "import" })}
        >{gt`Import Markdown`}</Button>
        <Button
          variant="outline"
          disabled={!ready || busy}
          onClick={() => setImporting(true)}
        >{gt`Import knowledge`}</Button>
      </div>
      <nav className="flex flex-wrap gap-1 border-b pb-2" aria-label={gt`Memory`}>
        {labels.map((label, i) => (
          <Button
            key={label}
            size="sm"
            variant={i === tab ? "outline" : "ghost"}
            aria-pressed={tab === i}
            disabled={busy}
            onClick={() => {
              choose(i);
              expand(false);
              focusNode("");
              fail("");
            }}
          >
            {label}
          </Button>
        ))}
      </nav>
      {tab < 3 && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              ref={input}
              type="search"
              aria-label={gt`Search memory`}
              placeholder={gt`Search memory`}
              maxLength={256}
              value={query}
              onChange={(e) => {
                readSequence.current++;
                wait(false);
                fail("");
                search(e.target.value);
                focusNode("");
              }}
            />
          </div>
          <Dictate
            search
            apply={(text) => {
              readSequence.current++;
              wait(false);
              fail("");
              search(text);
              focusNode("");
            }}
          />
        </div>
      )}
      {tab === 0 && (
        <section className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <div className="col-span-2 rounded-xl border p-4 md:col-span-1">
            <h2 className="font-medium">{gt`Memory health`}</h2>
            <p role="status" className="text-muted-foreground">
              {ready ? gt`Running` : result === undefined ? gt`Loading…` : unavailable}
            </p>
          </div>
          {counts?.generation === generation && !overview && (
            <div role="alert" className="col-span-2 rounded-xl border p-4">
              {gt`Could not load page counts.`}{" "}
              <Button onClick={() => retryOverview((n) => n + 1)}>{gt`Retry`}</Button>
            </div>
          )}
          {overview &&
            [
              [gt`Page count`, overview.pages],
              [gt`Versions`, overview.versions],
            ].map(([name, count]) => (
              <div key={name} className="rounded-xl border p-4">
                <h2>{name}</h2>
                <div className="text-xl font-semibold">{count}</div>
              </div>
            ))}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      <section aria-live="polite" className="space-y-3">
        {tab === 3 ? (
          <>
            <Activity kind="retrieval" request={request} denied={denied} />
            <Activity kind="delivery" request={request} denied={denied} />
          </>
        ) : tab === 4 ? (
          <>
            {reviewState === "pending" && <p role="status">{gt`Saving…`}</p>}
            {reviewState === "saved" && <p role="status">{gt`Saved`}</p>}
            {reviewState === "rejected" && (
              <p role="status">
                {gt`Reject`} · {gt`Done`}
              </p>
            )}
            {reviewState === "unknown" && (
              <p role="alert">{gt`Could not confirm the result. Check the status before trying again.`}</p>
            )}
            {(reviewState === "conflict" || reviewState === "duplicate") && (
              <div role="alert">
                {reviewState === "duplicate"
                  ? gt`This page already exists.`
                  : gt`The suggestion changed. Refresh and try again.`}{" "}
                <Button
                  onClick={() => {
                    setReview(null);
                    reload((n) => n + 1);
                  }}
                >{gt`Retry`}</Button>
              </div>
            )}
            <Suggestions
              key={refresh}
              request={request}
              denied={denied}
              review={review}
              busy={reviewState === "pending"}
            />
          </>
        ) : result === undefined ? (
          <p>{gt`Loading…`}</p>
        ) : result?.status === "hits" ? (
          <>
            {tab === 0 && result.hits[0] && (
              <div className="rounded-xl border p-3">
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-expanded={expanded}
                  onClick={() => expand(!expanded)}
                >{gt`Graph preview`}</Button>
                {expanded && (
                  <GraphPreview
                    key={result.hits[0].path}
                    path={result.hits[0].path}
                    request={request}
                    denied={denied}
                    busy={busy}
                    read={read}
                    navigate={(path) => {
                      focusNode(path);
                      choose(2);
                    }}
                  />
                )}
              </div>
            )}
            <h2 className="font-medium">
              {tab === 2
                ? gt`Select a page to explore its links`
                : query
                  ? gt`Search results`
                  : gt`Recent pages`}
            </h2>
            {!result.hits.length && <p>{gt`No pages found`}</p>}
            <div className="divide-y rounded-xl border">
              {result.hits.map((hit) => (
                <button
                  type="button"
                  disabled={busy}
                  className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                  key={hit.path}
                  onClick={() => (tab === 2 ? focusNode(hit.path) : void read(hit.path))}
                >
                  <BookOpenIcon className="size-4 shrink-0" />
                  <span className="min-w-0 wrap-anywhere">{hit.title || hit.path}</span>
                </button>
              ))}
            </div>
          </>
        ) : result?.status === "relations" && result.path === anchor ? (
          <>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => focusNode("")}
            >{gt`Back`}</Button>
            <MemoryGraph data={result} navigate={focusNode} read={read} busy={busy} />
          </>
        ) : (
          <div role="alert">
            {unavailable} <Button onClick={() => reload(refresh + 1)}>{gt`Retry`}</Button>
          </div>
        )}
      </section>
      {editor && (
        <MemoryDialog
          initial={editor}
          request={run}
          previous={editor.page ? previous.get(editor.page.path) : undefined}
          close={() => open(null)}
          saved={(old) => {
            if (old) remember((cache) => new Map(cache).set(old.path, old));
            else if (editor.page)
              remember((cache) => {
                const next = new Map(cache);
                next.delete(editor.page?.path ?? "");
                return next;
              });
            open(null);
            reload(refresh + 1);
          }}
        />
      )}
    </>
  );
}

function splitPage(page?: Page) {
  const heading = page?.body.match(/^# ([^\n]+)\r?\n+/);
  return {
    title: heading?.[1] ?? page?.title ?? "",
    body: page?.body.slice(heading?.[0].length ?? 0) ?? "",
  };
}

export function MemoryDialog({
  initial,
  request,
  previous,
  close,
  saved,
  message,
  projectName,
}: {
  initial: Editor;
  request: Request;
  previous?: Page | undefined;
  close: () => void;
  saved: (old?: Page) => void;
  message?: string;
  projectName?: string;
}) {
  const gt = useGT();
  const page = initial.page;
  const [mode, change] = useState(initial.mode);
  const [title, setTitle] = useState(splitPage(page).title);
  const [body, setBody] = useState(message ?? splitPage(page).body);
  const [preview, setPreview] = useState<Preview>();
  const [history, setHistory] = useState<Extract<OwnedMemoryResult, { status: "history" }>>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const writing = mode === "create" || mode === "edit";
  const editable = page?.path.startsWith("notes/");
  const markdown = writing ? `# ${title.trim()}\n\n${body.trim()}` : body;
  const validMarkdown = (text: string) => {
    const [heading, ...lines] = text.trim().split(/\r?\n/);
    const name = heading?.match(/^# [ \t]*(.+)$/)?.[1]?.trim();
    return Boolean(name && name.length <= 512 && lines.join("").trim() && text.length <= 64000);
  };
  const malformed = mode === "import" && !validMarkdown(body);
  const invalid =
    malformed || !body.trim() || markdown.length > 64000 || (writing && !title.trim());
  const old =
    previous?.path === page?.path && previous?.revision !== page?.revision ? previous : undefined;
  async function submit(action: Action) {
    wait(true);
    fail("");
    const result = await request(action);
    wait(false);
    switch (result?.status) {
      case "history":
        setHistory(result);
        change("compare");
        break;
      case "preview":
        if (!validMarkdown(result.body) || result.body !== body) {
          fail(gt`Check the Markdown title and body.`);
          break;
        }
        setPreview(result);
        change("preview");
        break;
      case "saved":
        saved(mode === "edit" ? page : undefined);
        break;
      case "deleted":
        saved();
        break;
      case "duplicate":
        fail(gt`This page already exists.`);
        break;
      case "conflict":
      case "missing":
        fail(gt`This page changed. Close and reopen it before saving.`);
        break;
      case "denied":
        fail(gt`Access denied`);
        break;
      default:
        fail(gt`The memory service is unavailable.`);
    }
  }
  const titles = {
    create: gt`New page`,
    edit: gt`Edit page`,
    read: title,
    compare: gt`Compare versions`,
    delete: gt`Delete page?`,
    import: gt`Import Markdown`,
    preview: gt`Markdown preview`,
  };
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !busy) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{titles[mode]}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {projectName && <p>{projectName}</p>}
          {writing && (
            <label className="block">
              {gt`Title`}
              <Input
                disabled={busy}
                value={title}
                maxLength={512}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
          )}
          {(writing || mode === "import") && (
            <label className="block">
              {gt`Content`}
              <Textarea
                disabled={busy}
                rows={9}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
          )}
          {writing && !busy && (
            <Dictate
              apply={(text) => setBody((current) => (current ? current + "\n" + text : text))}
            />
          )}
          {malformed && (
            <p role="status">{gt`Start with # and a title, then add content on a new line.`}</p>
          )}
          {markdown.length > 64000 && <p role="alert">{gt`Use at most 64,000 characters.`}</p>}
          {mode === "preview" && preview && (
            <>
              <p className="whitespace-pre-wrap wrap-anywhere">{preview.body}</p>
              {preview.duplicate && <p role="alert">{gt`This page already exists.`}</p>}
            </>
          )}
          {mode === "delete" && <p className="wrap-anywhere">{title}</p>}
          {page && (mode === "read" || mode === "compare") && (
            <>
              <p className="text-muted-foreground">
                {gt`Origin`} ·{" "}
                {
                  {
                    manual: gt`Manual`,
                    markdown: "Markdown",
                    proposal: gt`Suggestion`,
                    unknown: gt`Unknown`,
                  }[page.origin]
                }
              </p>
              <p className="whitespace-pre-wrap wrap-anywhere">{body}</p>
              {mode === "compare" && (
                <>
                  <p>{gt`History shows matching titles only. Previous text is from this session.`}</p>
                  <h3>{title}</h3>
                  {old && (
                    <section>
                      <h3>{gt`Previous version`}</h3>
                      <p>{splitPage(old).title}</p>
                      <p className="whitespace-pre-wrap wrap-anywhere">{splitPage(old).body}</p>
                    </section>
                  )}
                  {history?.versions
                    .filter((v) => v.superseded && v.revision !== old?.revision)
                    .map((v) => (
                      <p key={v.revision}>
                        {v.title} · {gt`Only the title is available.`}
                      </p>
                    ))}
                  {!old && !history?.versions.some((v) => v.superseded) && (
                    <p>{gt`No previous version found`}</p>
                  )}
                </>
              )}
              {!editable && <p>{gt`Read only`}</p>}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={close}>{gt`Cancel`}</Button>
          {writing && (
            <Button
              disabled={busy || invalid}
              onClick={() =>
                void submit(
                  page
                    ? { kind: "edit", path: page.path, revision: page.revision, body: markdown }
                    : { kind: "create", path: `notes/${randomUUID()}.md`, body: markdown },
                )
              }
            >{gt`Save`}</Button>
          )}
          {page && mode === "read" && (
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void submit({ kind: "history", path: page.path })}
              >{gt`Compare versions`}</Button>
              {editable && (
                <>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => change("edit")}
                  >{gt`Edit`}</Button>
                  <Button
                    variant="ghost-destructive"
                    disabled={busy}
                    onClick={() => change("delete")}
                  >{gt`Delete`}</Button>
                </>
              )}
            </>
          )}
          {mode === "delete" && page && (
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void submit({
                  kind: "delete",
                  path: page.path,
                  revision: page.revision,
                  confirmed: true,
                })
              }
            >{gt`Confirm deletion`}</Button>
          )}
          {mode === "import" && (
            <Button
              disabled={invalid || busy}
              onClick={() => void submit({ kind: "preview", body })}
            >{gt`Preview`}</Button>
          )}
          {mode === "preview" && preview && (
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => change("import")}
              >{gt`Back`}</Button>
              <Button
                disabled={
                  busy || preview.duplicate || !validMarkdown(preview.body) || preview.body !== body
                }
                onClick={() =>
                  void submit({
                    kind: "import",
                    body: preview.body,
                    digest: preview.digest,
                    confirmed: true,
                  })
                }
              >{gt`Import`}</Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function MemoryMessage({
  thread,
  text,
  close,
}: {
  thread: ScopedThreadRef;
  text: string;
  close: () => void;
}) {
  const gt = useGT();
  const shell = useThreadShell(thread);
  const projects = useMemoryProjects();
  const project = projects.find(
    (p) => p.environmentId === thread.environmentId && p.id === shell?.projectId,
  );
  return project ? (
    <MessageEditor key={scopeKey(project)} project={project} text={text} close={close} />
  ) : (
    <Dialog open onOpenChange={close}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Access denied`}</DialogTitle>
        </DialogHeader>
      </DialogPopup>
    </Dialog>
  );
}
function MessageEditor({
  project,
  text,
  close,
}: {
  project: ReturnType<typeof useMemoryProjects>[number];
  text: string;
  close: () => void;
}) {
  const gt = useGT();
  const { allowed, connected, request, session } = useMemory(project);
  if (!allowed || !connected)
    return (
      <Dialog open onOpenChange={close}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {connected ? gt`Access denied` : gt`The memory service is unavailable.`}
            </DialogTitle>
          </DialogHeader>
        </DialogPopup>
      </Dialog>
    );
  return (
    <ProjectContext value={project}>
      <MemoryDialog
        key={session}
        initial={{ mode: "create" }}
        message={text}
        projectName={`${project.title} · ${project.label}`}
        request={request}
        close={close}
        saved={() => close()}
      />
    </ProjectContext>
  );
}

type ResourceProps = { request: Request; denied: () => void };
type Relations = Extract<OwnedMemoryResult, { status: "relations" }>;
type GraphActions = { navigate: (path: string) => void; read: (path: string) => void };
function useResource(
  { request, denied }: ResourceProps,
  kind: "retrieval" | "delivery" | "suggestions" | "relations",
  path = "",
) {
  const [responseState, set] = useState<{ attempt: number; response: OwnedMemoryResult | null }>();
  const [attempt, reload] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the active view with its scoped server resource
  useEffect(() => {
    let active = true;
    void boundedRequest(request, kind === "relations" ? { kind, path } : { kind }).then(
      (response) => {
        if (!active) return;
        if (response?.status === "denied") denied();
        else set({ attempt, response });
      },
    );
    return () => {
      active = false;
    };
  }, [request, denied, kind, path, attempt]);
  return {
    result: responseState?.attempt === attempt ? responseState.response : undefined,
    retry: () => {
      reload((n) => n + 1);
    },
  };
}
function ResourceStatus({ loading, retry }: { loading: boolean; retry: () => void }) {
  const gt = useGT();
  return loading ? (
    <p role="status">{gt`Loading…`}</p>
  ) : (
    <div role="alert">
      {gt`The memory service is unavailable.`} <Button onClick={retry}>{gt`Retry`}</Button>
    </div>
  );
}

function Activity(props: ResourceProps & { kind: "retrieval" | "delivery" }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { result, retry } = useResource(props, props.kind);
  const retrieved = props.kind === "retrieval";
  return (
    <section className="space-y-2 rounded-xl border p-4">
      <h2 className="font-medium">{retrieved ? gt`Retrieved pages` : gt`Accepted by adapter`}</h2>
      {result?.status === "activity" &&
      result.stage === (retrieved ? "retrieval" : "adapterAccepted") ? (
        result.events.length ? (
          <ul className="divide-y">
            {result.events.map((event) => (
              <li key={event.lookupId} className="flex flex-wrap justify-between gap-2 py-2">
                <time>{new Date(event.at).toLocaleString(locale)}</time>
                <span>
                  {gt`Page count`} · {event.pageCount}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>{gt`No activity yet`}</p>
        )
      ) : (
        <ResourceStatus loading={result === undefined} retry={retry} />
      )}
    </section>
  );
}

function Suggestions(
  props: ResourceProps & {
    busy: boolean;
    review: (revision: string, decision: "accept" | "reject") => Promise<void>;
  },
) {
  const gt = useGT();
  const { busy, review } = props;
  const { result, retry } = useResource(props, "suggestions");
  if (result?.status !== "suggestions")
    return <ResourceStatus loading={result === undefined} retry={retry} />;
  return (
    <>
      {!result.proposals.length && <p>{gt`No pending suggestions`}</p>}
      {result.proposals.map((item) => (
        <article className="space-y-3 rounded-xl border p-4" key={item.revision}>
          <h2 className="font-medium wrap-anywhere">{item.path}</h2>
          <p className="whitespace-pre-wrap wrap-anywhere">{item.body}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() => void review(item.revision, "accept")}
            >{gt`Accept and save`}</Button>
            <Button
              disabled={busy}
              variant="outline"
              onClick={() => void review(item.revision, "reject")}
            >{gt`Reject`}</Button>
          </div>
        </article>
      ))}
    </>
  );
}

function GraphPreview(props: ResourceProps & GraphActions & { path: string; busy: boolean }) {
  const { result, retry } = useResource(props, "relations", props.path);
  return result?.status === "relations" && result.path === props.path ? (
    <MemoryGraph data={result} read={props.read} navigate={props.navigate} busy={props.busy} />
  ) : (
    <ResourceStatus loading={result === undefined} retry={retry} />
  );
}

function MemoryGraph({
  data,
  navigate,
  read,
  busy,
}: GraphActions & { data: Relations; busy: boolean }) {
  const gt = useGT();
  const [list, showList] = useState(false);
  return (
    <section className="space-y-3 rounded-xl border p-3">
      <Button
        variant="ghost"
        aria-pressed={list}
        onClick={() => showList(!list)}
      >{gt`Link list`}</Button>
      <div
        className={list ? "space-y-2" : "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center"}
      >
        <Button disabled={busy} title={data.path} onClick={() => read(data.path)}>
          <span className="truncate">{data.path}</span>
        </Button>
        {!data.edges.length ? (
          <p className="px-3">{gt`No links found`}</p>
        ) : (
          <ul>
            {data.edges.map((edge, index) => {
              const outgoing = edge.direction === "link";
              const label = outgoing ? gt`Outgoing link` : gt`Incoming link`;
              return (
                <li key={edge.direction + edge.path} className="flex items-center">
                  {list ? (
                    <span className="shrink-0 pe-2 text-muted-foreground">{label}</span>
                  ) : (
                    <div className="relative flex h-12 w-12 shrink-0 items-center text-muted-foreground">
                      <span
                        className={`absolute left-1/2 border-l ${index === 0 ? "top-1/2" : "top-0"} ${index === data.edges.length - 1 ? "bottom-1/2" : "bottom-0"}`}
                      />
                      {index === Math.floor(data.edges.length / 2) && (
                        <span
                          className={`absolute left-0 w-1/2 border-t ${data.edges.length % 2 ? "top-1/2" : "top-0"}`}
                        />
                      )}
                      <span className="absolute right-0 w-1/2 border-t" />
                      {outgoing ? (
                        <ArrowRightIcon className="absolute right-0 size-4" aria-label={label} />
                      ) : (
                        <ArrowLeftIcon className="absolute left-1/2 size-4" aria-label={label} />
                      )}
                    </div>
                  )}
                  <Button
                    disabled={busy}
                    title={edge.path}
                    variant="outline"
                    onClick={() => navigate(edge.path)}
                  >
                    <span className="truncate">{edge.path}</span>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {data.truncated && <p>{gt`Only the first 50 links are shown.`}</p>}
    </section>
  );
}

function Dictate({ search = false, apply }: { search?: boolean; apply: (text: string) => void }) {
  const project = useContext(ProjectContext);
  const gt = useGT();
  const [open, show] = useState(false);
  if (!project) return null;
  const label = search ? gt`Dictate search` : gt`Dictate content`;
  return (
    <>
      <Button variant="outline" aria-label={label} title={label} onClick={() => show(true)}>
        <MicIcon />
      </Button>
      {open && (
        <DictationDialog
          project={project}
          label={label}
          limit={search ? 256 : 64000}
          apply={apply}
          close={() => show(false)}
        />
      )}
    </>
  );
}
function DictationDialog({
  project,
  label,
  limit,
  apply,
  close,
}: {
  project: MemoryProject;
  label: string;
  limit: number;
  apply: (text: string) => void;
  close: () => void;
}) {
  const gt = useGT();
  const ownerKey = useId();
  const [text, edit] = useState("");
  const speech = useEnvironmentSpeechInput({
    environmentId: project.environmentId,
    projectId: project.id,
    ownerKey,
    label,
    offerSetup: false,
    cleanup: false,
    readsActivity: false,
    acceptsAudio: false,
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: edit,
  });
  const { cancel } = speech;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release recordings and retained retry audio when the scoped review closes
  useEffect(() => () => cancel(), [cancel]);
  const { phase, errorCode } = speech.state;
  const unavailable = !speech.available || speech.setup.open;
  const idle = phase === "idle";
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <p className="wrap-anywhere">
            {project.title} · {project.label}
          </p>
          <p className="text-muted-foreground">
            {gt`Transcription`} · {speech.transcriptionEnvironmentLabel ?? gt`Voice settings`}
          </p>
          {phase === "error" || unavailable ? (
            <p role="alert">
              {errorCode === "microphone-blocked"
                ? gt`Microphone access denied.`
                : gt`Check Voice settings or continue typing.`}
            </p>
          ) : phase === "recording" ? (
            <Button onClick={() => void speech.stop()}>{gt`Stop voice input`}</Button>
          ) : !idle ? (
            <p role="status">{gt`Loading…`}</p>
          ) : (
            <Button onClick={() => void speech.start()}>{gt`Start voice input`}</Button>
          )}
          <label className="block">
            {gt`Transcript`}
            <Textarea
              rows={4}
              disabled={!idle}
              value={text}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          {text.trim().length > limit && (
            <p role="alert">{gt`Shorten the transcript before continuing.`}</p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>{gt`Cancel`}</Button>
          <Button
            disabled={!idle || !text.trim() || text.trim().length > limit}
            onClick={() => {
              apply(text.trim());
              close();
            }}
          >{gt`Use transcript`}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
