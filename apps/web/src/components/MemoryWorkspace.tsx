import { randomUUID } from "../lib/utils";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadShell } from "../state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useState, useEffect, useRef } from "react";
import { useGT } from "gt-react";
import type { OwnedMemoryRequest, OwnedMemoryResult } from "@t3tools/contracts";
import { BookOpenIcon, PlusIcon, ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { useMemory, useMemoryProjects, type MemoryScope } from "../state/memory";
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
type Editor = { mode: Mode; page?: Page; preview?: Preview };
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

function ProjectMemory({ project }: { project: MemoryScope }) {
  const gt = useGT();
  const { allowed, connected, request, session } = useMemory(project);
  const [attempt, retry] = useState(0);
  const [blocked, block] = useState(false);
  const deny = useStableCallback(() => block(true));
  if (!connected) return <p role="alert">{gt`The memory service is unavailable.`}</p>;
  if (!allowed) return <p role="alert">{gt`Read only. Memory requires write access.`}</p>;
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
  return <Workspace key={JSON.stringify([attempt, session])} request={request} denied={deny} />;
}

function Workspace({ request, denied }: { request: Request; denied: () => void }) {
  const gt = useGT();
  const [tab, choose] = useState(0);
  const [query, search] = useState("");
  const [refresh, reload] = useState(0);
  const [editor, open] = useState<Editor | null>(null);
  const [responseState, setResult] = useState<{ key: string; value: OwnedMemoryResult | null }>();
  const [counts, summary] = useState<{
    generation: number;
    data: Extract<OwnedMemoryResult, { status: "overview" }> | undefined;
  }>();
  const overview = counts?.generation === refresh ? counts.data : undefined;
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [anchor, focusNode] = useState("");
  const [previous, remember] = useState<Page>();
  const resultKey = JSON.stringify([tab, anchor, query, refresh]);
  const result = responseState?.key === resultKey ? responseState.value : undefined;
  const input = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the search shortcut only while the workspace is open
  useEffect(() => {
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
  }, [editor]);
  const labels = [gt`Overview`, gt`Pages`, gt`Graph`, gt`Activity`, gt`Review`];
  const unavailable = gt`The memory service is unavailable.`;
  const run = async (action: Action) => {
    const response = await request(action);
    if (response?.status === "denied") denied();
    return response;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the project list with server search and navigation
  useEffect(() => {
    let active = true;

    const load = async () => {
      const term = query.trim();
      const response = await request(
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
    void request({ kind: "overview" }).then((r) => {
      if (active) {
        if (r?.status === "denied") denied();
        summary({ generation: refresh, data: r?.status === "overview" ? r : undefined });
      }
    });
    return () => {
      active = false;
    };
  }, [request, refresh, denied]);
  async function read(path: string) {
    wait(true);
    fail("");
    const page = await run({ kind: "page", path });
    if (page?.status === "page" && page.path === path) open({ mode: "read", page });
    else fail(page?.status === "missing" ? gt`Page not found` : unavailable);
    wait(false);
  }
  const ready = result?.status === "hits" || result?.status === "relations";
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
      </div>
      <nav className="flex flex-wrap gap-1 border-b pb-2" aria-label={gt`Memory`}>
        {labels.map((label, i) => (
          <Button
            key={label}
            size="sm"
            variant={i === tab ? "outline" : "ghost"}
            aria-pressed={tab === i}
            disabled={i > 2 || busy}
            onClick={() => {
              choose(i);
              focusNode("");
              fail("");
            }}
          >
            {label}
          </Button>
        ))}
      </nav>
      <Input
        ref={input}
        type="search"
        aria-label={gt`Search memory`}
        placeholder={gt`Search memory`}
        maxLength={256}
        value={query}
        onChange={(e) => {
          search(e.target.value);
          focusNode("");
        }}
      />
      {tab === 0 && (
        <section className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <div className="col-span-2 rounded-xl border p-4 md:col-span-1">
            <h2 className="font-medium">{gt`Memory health`}</h2>
            <p role="status" className="text-muted-foreground">
              {ready ? gt`Running` : result === undefined ? gt`Loading…` : unavailable}
            </p>
          </div>
          {overview &&
            [
              [gt`Page count`, overview.pages],
              [gt`Versions`, overview.versions],
            ].map(([name, count]) => (
              <div key={name} className="rounded-xl border p-4">
                {name}
                <div className="text-xl font-semibold">{count}</div>
              </div>
            ))}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      <section aria-live="polite" className="space-y-3">
        {result === undefined ? (
          <p>{gt`Loading…`}</p>
        ) : result?.status === "hits" ? (
          <>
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
        ) : result?.status === "relations" ? (
          <>
            <Button variant="ghost" onClick={() => focusNode("")}>{gt`Back`}</Button>
            <div className="flex flex-col items-center gap-3 rounded-xl border p-4">
              <Button disabled={busy} onClick={() => void read(anchor)}>
                <span className="truncate">{anchor}</span>
              </Button>
              {!result.edges.length && <p>{gt`No links found`}</p>}
              {result.edges.map((edge) => (
                <div
                  className="flex max-w-full items-center gap-2"
                  key={edge.direction + edge.path}
                >
                  {edge.direction === "link" ? (
                    <ArrowRightIcon aria-label={gt`Outgoing link`} />
                  ) : (
                    <ArrowLeftIcon aria-label={gt`Incoming link`} />
                  )}
                  <Button variant="outline" onClick={() => focusNode(edge.path)}>
                    <span className="truncate">{edge.path}</span>
                  </Button>
                </div>
              ))}
              {result.truncated && <p>{gt`Only the first 50 links are shown.`}</p>}
            </div>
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
          previous={previous}
          close={() => open(null)}
          saved={(old) => {
            remember(old);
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
  const invalid = !body.trim() || markdown.length > 64000 || (writing && !title.trim());
  const old =
    previous?.path === page?.path &&
    history?.versions.some((v) => v.revision === previous?.revision && v.superseded)
      ? previous
      : undefined;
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
              <Input value={title} maxLength={512} onChange={(e) => setTitle(e.target.value)} />
            </label>
          )}
          {(writing || mode === "import") && (
            <label className="block">
              {gt`Content`}
              <Textarea rows={9} value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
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
                  {old && (
                    <section>
                      <h3>{gt`Previous version`}</h3>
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
                  {!history?.versions.some((v) => v.superseded) && (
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
                disabled={busy || preview.duplicate}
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
    <MemoryDialog
      key={session}
      initial={{ mode: "create" }}
      message={text}
      projectName={`${project.title} · ${project.label}`}
      request={request}
      close={close}
      saved={() => close()}
    />
  );
}
