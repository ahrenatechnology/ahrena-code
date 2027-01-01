import { KnowledgeImport, useKnowledgeLabels } from "./KnowledgeImport";
import { MemoryDictationDialog } from "./MemoryDictationDialog";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { randomUUID } from "../lib/utils";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadShell } from "../state/entities";
import { useEnvironments } from "../state/environments";
import type { EnvironmentId, OwnedMemoryLayer, ScopedThreadRef } from "@t3tools/contracts";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useId,
  type ReactNode,
} from "react";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import type { OwnedMemoryRequest, OwnedMemoryResult } from "@t3tools/contracts";
import {
  MicIcon,
  BrainIcon,
  PlusIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ActivityIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  InboxIcon,
  LayoutDashboardIcon,
  NetworkIcon,
  PlugIcon,
  SearchIcon,
  Settings2Icon,
} from "lucide-react";
import {
  reportMemoryFailure,
  useMemory,
  useMemoryProjects,
  type MemoryScope,
} from "../state/memory";
import { cn } from "../lib/utils";
import { AppRouteModal, AppRouteModalClose } from "./AppRouteModal";
import ChatMarkdown from "./ChatMarkdown";
import { ServicesSettingsContent, useMemoryServiceLabel } from "./settings/OwnedMemorySection";
import { serverEnvironment } from "../state/server";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Radio, RadioGroup } from "./ui/radio-group";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "./ui/sidebar";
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

type Request = ReturnType<typeof useMemory>["request"];
type Action = OwnedMemoryRequest["action"];
type Page = Extract<OwnedMemoryResult, { status: "page" }>;
type Preview = Extract<OwnedMemoryResult, { status: "preview" }>;
type History = Extract<OwnedMemoryResult, { status: "history" }>;
type Mode = "create" | "edit" | "read" | "compare" | "delete" | "import" | "preview";
type Editor = { mode: Mode; page?: Page; history?: History };
function scopeKey(scope: MemoryScope) {
  return JSON.stringify([scope.environmentId, scope.id]);
}
const layered = (layer: OwnedMemoryLayer | undefined) => (layer ? { layer } : {});

const MEMORY_SECTIONS = [
  "overview",
  "pages",
  "graph",
  "review",
  "sources",
  "activity",
  "settings",
] as const;
export type MemorySection = (typeof MEMORY_SECTIONS)[number];
export function parseMemorySection(value: unknown): MemorySection | undefined {
  return MEMORY_SECTIONS.find((section) => section === value);
}
const SCOPED_SECTIONS: ReadonlySet<MemorySection> = new Set([
  "overview",
  "pages",
  "graph",
  "review",
]);
const SECTION_ICONS = {
  overview: LayoutDashboardIcon,
  pages: FileTextIcon,
  graph: NetworkIcon,
  review: InboxIcon,
  sources: PlugIcon,
  activity: ActivityIcon,
  settings: Settings2Icon,
} satisfies Record<MemorySection, unknown>;

function useSectionLabels(): Record<MemorySection, string> {
  const gt = useGT();
  return {
    overview: gt`Overview`,
    pages: gt`Pages`,
    graph: gt`Graph`,
    review: gt`Review`,
    sources: gt`Sources`,
    activity: gt`Activity`,
    settings: gt({ context: "Memory section" })`Settings`,
  };
}

/** Memory opens over the page it was opened from, as Settings and Usage do. */
export function MemoryWorkspace({
  initialSection,
}: {
  initialSection?: MemorySection | undefined;
}) {
  const gt = useGT();
  const projects = useMemoryProjects();
  return (
    <AppRouteModal label={gt`Memory`}>
      <MemoryFrame initialSection={initialSection ?? "overview"} projects={projects} />
    </AppRouteModal>
  );
}

function MemoryFrame({
  initialSection,
  projects,
}: {
  initialSection: MemorySection;
  projects: readonly MemoryProject[];
}) {
  const gt = useGT();
  const labels = useSectionLabels();
  const { environments } = useEnvironments();
  const [section, go] = useState(initialSection);
  const [layer, setLayer] = useState<OwnedMemoryLayer>("global");
  const [chosenEnvironment, chooseEnvironment] = useState<EnvironmentId | null>(null);
  const choices = new Map<EnvironmentId, string>();
  for (const p of projects) choices.set(p.environmentId, p.label);
  for (const e of environments)
    if (!choices.has(e.environmentId)) choices.set(e.environmentId, e.label);
  const environmentId =
    chosenEnvironment && choices.has(chosenEnvironment)
      ? chosenEnvironment
      : (projects[0]?.environmentId ?? environments[0]?.environmentId);
  const environmentProjects = projects.filter((p) => p.environmentId === environmentId);
  const [key, select] = useState<string | null>(null);
  // Global memory is reached through a project of the environment, which carries the access.
  const project = environmentProjects.find((p) => scopeKey(p) === key) ?? environmentProjects[0];
  const scoped = SCOPED_SECTIONS.has(section);
  const navGroups: { heading: string | null; items: MemorySection[] }[] = [
    { heading: null, items: ["overview", "pages", "graph"] },
    { heading: gt`Input`, items: ["review", "sources", "activity"] },
    { heading: gt`System`, items: ["settings"] },
  ];
  return (
    <div className="relative flex min-h-0 flex-1">
      <nav
        aria-label={gt`Memory sections`}
        className="flex w-52 shrink-0 flex-col border-e bg-sidebar text-sidebar-foreground max-md:w-14"
      >
        <SidebarContent className="overflow-x-hidden">
          <SidebarGroup>
            <div className="flex flex-col gap-4">
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton onClick={() => go("pages")}>
                    <SearchIcon />
                    <span className="grow truncate max-md:sr-only">{gt`Search`}</span>
                    <kbd className="text-xs text-sidebar-muted-foreground max-md:hidden">/</kbd>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
              {navGroups.map((group, index) => (
                <div key={group.heading ?? index} className="flex flex-col gap-1">
                  {group.heading && (
                    <h3 className="px-2 text-xs font-medium text-sidebar-muted-foreground/80 max-md:sr-only">
                      {group.heading}
                    </h3>
                  )}
                  <SidebarMenu>
                    {group.items.map((id) => {
                      const Icon = SECTION_ICONS[id];
                      return (
                        <SidebarMenuItem key={id}>
                          <SidebarMenuButton
                            aria-current={section === id ? "page" : undefined}
                            isActive={section === id}
                            onClick={() => go(id)}
                          >
                            <Icon />
                            <span className="truncate max-md:sr-only">{labels[id]}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      );
                    })}
                  </SidebarMenu>
                </div>
              ))}
            </div>
          </SidebarGroup>
        </SidebarContent>
        <div className="flex items-center gap-2 p-3 text-xs text-sidebar-muted-foreground max-md:hidden">
          <BrainIcon className="size-4 shrink-0" />
          {environmentId ? (
            <MemoryServiceStatus key={environmentId} environmentId={environmentId} />
          ) : (
            <span role="status">{gt`No environment`}</span>
          )}
        </div>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b ps-5 pe-2">
          <h2 className="min-w-0 truncate text-sm">
            <span className="text-muted-foreground max-sm:hidden">{gt`Memory`} › </span>
            <span className="font-medium">{labels[section]}</span>
          </h2>
          <div className="ms-auto flex min-w-0 items-center gap-1">
            {scoped && (
              <div role="group" aria-label={gt`Scope`} className="flex gap-0.5">
                {(
                  [
                    ["global", gt`Global`, GlobeIcon],
                    ["project", gt`Project`, FolderIcon],
                  ] as const
                ).map(([value, label, Icon]) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={layer === value ? "outline" : "ghost"}
                    aria-pressed={layer === value}
                    onClick={() => setLayer(value)}
                  >
                    <Icon />
                    {label}
                  </Button>
                ))}
              </div>
            )}
            {scoped && layer === "project" && (
              <Select
                value={project ? scopeKey(project) : null}
                onValueChange={(value) => select(value)}
              >
                <SelectTrigger size="sm" aria-label={gt`Choose project`} className="w-auto">
                  <SelectValue placeholder={gt`Choose project`}>
                    {() => project?.title ?? gt`Choose project`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {environmentProjects.map((p) => (
                    <SelectItem key={scopeKey(p)} value={scopeKey(p)}>
                      {p.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
            {choices.size > 1 && (
              <Select
                value={environmentId ?? null}
                onValueChange={(value) => {
                  chooseEnvironment(value);
                  select(null);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Environment`} className="w-auto">
                  <SelectValue placeholder={gt`Environment`}>
                    {() => (environmentId && choices.get(environmentId)) ?? gt`Environment`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {[...choices].map(([id, label]) => (
                    <SelectItem key={id} value={id}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
            <AppRouteModalClose />
          </div>
        </header>
        {section === "settings" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <ServicesSettingsContent environments={environments} machine={environmentId} />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both text-sm">
            <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6">
              {project ? (
                <ProjectMemory
                  key={scopeKey(project)}
                  project={project}
                  section={section}
                  layer={layer}
                  go={go}
                />
              ) : (
                <p>{gt`Select a project to open memory.`}</p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type MemoryProject = ReturnType<typeof useMemoryProjects>[number];
type View = {
  section: MemorySection;
  layer: OwnedMemoryLayer;
  go: (section: MemorySection) => void;
};
const ProjectContext = createContext<MemoryProject | null>(null);
function ProjectMemory({ project, ...view }: View & { project: MemoryProject }) {
  const gt = useGT();
  const { allowed, connected, request, session } = useMemory(project);
  if (!connected) return <p role="alert">{gt`The memory service is unavailable.`}</p>;
  if (!allowed) return <p role="alert">{gt`Read only. Memory requires write access.`}</p>;
  return (
    <ProjectContext value={project}>
      <MemorySession key={session} request={request} {...view} />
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

function MemorySession({ request, ...view }: View & { request: Request }) {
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
  return <Workspace key={attempt} request={request} denied={deny} {...view} />;
}

/** A titled group of rows, as the wireframe's sections are drawn. */
function MemoryBlock({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 id={id} className="text-base font-semibold">
            {title}
          </h2>
          {description && <p className="text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      <div className="divide-y rounded-xl border">{children}</div>
    </section>
  );
}

function LayerBadge({ layer }: { layer: OwnedMemoryLayer | undefined }) {
  const gt = useGT();
  if (!layer) return null;
  return (
    <Badge variant="outline" size="sm" className="shrink-0">
      {layer === "global" ? gt`Global` : gt`Project`}
    </Badge>
  );
}

function Workspace({
  request,
  denied,
  section,
  layer,
  go,
}: View & { request: Request; denied: () => void }) {
  const gt = useGT();
  const project = useContext(ProjectContext);
  const { sources: sourceLabels } = useKnowledgeLabels();
  const [importing, setImporting] = useState(false);
  const [query, search] = useState("");
  const [searchLayer, filterSearch] = useState<OwnedMemoryLayer | "both">("both");
  const [refresh, reload] = useState(0);
  const [editor, open] = useState<Editor | null>(null);
  const [reading, show] = useState<Page | null>(null);
  const [responseState, setResult] = useState<{ key: string; value: OwnedMemoryResult | null }>();
  const [counts, summary] = useState<{
    generation: number;
    data: Extract<OwnedMemoryResult, { status: "overview" }> | undefined;
  }>();

  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [anchor, focusNode] = useState("");
  const [anchorLayer, setAnchorLayer] = useState<OwnedMemoryLayer>();
  const readSequence = useRef(0);
  const [reviewState, setReview] = useState<
    "pending" | "saved" | "rejected" | "conflict" | "duplicate" | "unknown" | null
  >(null);
  const [previous, remember] = useState(() => new Map<string, Page>());
  const [expanded, expand] = useState(false);
  const [overviewRetry, retryOverview] = useState(0);
  const [shownSection, setShownSection] = useState(section);
  const [shownLayer, setShownLayer] = useState(layer);
  if (shownSection !== section || shownLayer !== layer) {
    // Each section opens fresh; the graph starts from the page being read.
    const graphFrom = section === "graph" ? reading : null;
    setShownSection(section);
    setShownLayer(layer);
    expand(false);
    focusNode(graphFrom?.path ?? "");
    setAnchorLayer(graphFrom?.layer);
    fail("");
    if (section !== "sources") setImporting(false);
    if (layer !== shownLayer) show(null);
  }
  const listed = section === "overview" || section === "pages" || section === "graph";
  const searchable = section === "pages" || section === "graph";
  const [focusSearch, requestSearchFocus] = useState(false);
  const generation = refresh + overviewRetry;
  const overview = counts?.generation === generation ? counts.data : undefined;
  const resultKey = JSON.stringify([section, layer, anchor, query, searchLayer, refresh]);
  const result = responseState?.key === resultKey ? responseState.value : undefined;
  const input = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the search shortcut only while the workspace is open
  useEffect(() => {
    if (!listed) return;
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
          event.target.closest(
            "input,textarea,[contenteditable=true],[role=dialog]:not([data-app-modal])",
          ))
      )
        return;
      event.preventDefault();
      if (input.current) input.current.focus();
      else {
        requestSearchFocus(true);
        go("pages");
      }
    };
    view?.addEventListener("keydown", focusSearch);
    return () => view?.removeEventListener("keydown", focusSearch);
  }, [editor, listed, go]);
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the page list with server search and navigation
  useEffect(() => {
    let active = true;

    if (!listed) return;
    const load = async () => {
      const term = query.trim();
      const response = await boundedRequest(
        request,
        section === "graph" && anchor
          ? { kind: "relations", path: anchor, ...layered(anchorLayer) }
          : term
            ? {
                kind: "search",
                query: term,
                ...layered(searchLayer === "both" ? undefined : searchLayer),
              }
            : { kind: "pages", layer },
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
  }, [request, query, section, layer, anchor, anchorLayer, searchLayer, resultKey, denied, listed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh server counts after writes
  useEffect(() => {
    let active = true;
    void boundedRequest(request, { kind: "overview", layer }).then((r) => {
      if (active) {
        if (r?.status === "denied") denied();
        summary({ generation, data: r?.status === "overview" ? r : undefined });
      }
    });
    return () => {
      active = false;
    };
  }, [request, generation, denied, layer]);
  async function read(path: string, pageLayer?: OwnedMemoryLayer) {
    const sequence = ++readSequence.current;
    wait(true);
    fail("");
    const page = await boundedRequest(request, { kind: "page", path, ...layered(pageLayer) });
    if (readSequence.current !== sequence) return;
    if (page?.status === "denied") {
      denied();
      return;
    }
    if (page?.status === "page" && page.path === path) {
      show(page);
      if (section !== "pages") go("pages");
    } else fail(page?.status === "missing" ? gt`Page not found` : unavailable);
    wait(false);
  }
  async function compare(page: Page) {
    wait(true);
    fail("");
    const history = await run({ kind: "history", path: page.path, ...layered(page.layer) });
    wait(false);
    if (history?.status === "history") open({ mode: "compare", page, history });
    else if (history?.status !== "denied") fail(unavailable);
  }
  const ready = result?.status === "hits" || result?.status === "relations";
  const startImport = () => {
    setImporting(true);
    go("sources");
  };
  const actions = (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!ready || busy} onClick={() => open({ mode: "create" })}>
        <PlusIcon />
        {gt`New page`}
      </Button>
      <Button
        size="sm"
        disabled={!ready || busy}
        variant="outline"
        onClick={() => open({ mode: "import" })}
      >{gt`Import Markdown`}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={startImport}>
        {gt`Import knowledge`}
      </Button>
    </div>
  );
  const heading = (title: string, description: string, end?: ReactNode) => (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-muted-foreground">{description}</p>
      </div>
      {end}
    </div>
  );
  const scopeTitle =
    layer === "global"
      ? heading(
          gt`Global memory`,
          gt`Read by every agent in every project of this environment. New pages go here by default.`,
          actions,
        )
      : heading(
          gt`Project memory`,
          gt`Read only by sessions in ${project?.title ?? ""}, together with the global memory.`,
          actions,
        );
  if (section === "sources" && importing && project)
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
      {listed && scopeTitle}
      {searchable && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              ref={input}
              autoFocus={focusSearch}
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
          {query.trim() && (
            <div role="group" aria-label={gt`Search scope`} className="flex shrink-0 gap-0.5">
              {(
                [
                  ["both", gt`Both`],
                  ["global", gt`Global`],
                  ["project", gt`Project`],
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  size="sm"
                  variant={searchLayer === value ? "outline" : "ghost"}
                  aria-pressed={searchLayer === value}
                  onClick={() => filterSearch(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}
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
      {section === "overview" && (
        <>
          <div className="flex items-center gap-3 rounded-xl border p-3">
            <Badge variant={ready ? "success" : result === undefined ? "outline" : "error"}>
              <span role="status">
                {ready ? gt`Running` : result === undefined ? gt`Loading…` : unavailable}
              </span>
            </Badge>
            <span className="grow" />
            <Button size="sm" variant="ghost" onClick={() => go("settings")}>
              {gt({ context: "Memory section" })`Settings`}
            </Button>
          </div>
          {counts?.generation === generation && !overview && (
            <div role="alert" className="flex items-center gap-2 rounded-xl border p-3">
              <span className="grow">{gt`Could not load page counts.`}</span>
              <Button size="sm" onClick={() => retryOverview((n) => n + 1)}>{gt`Retry`}</Button>
            </div>
          )}
          {overview && (
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  [gt`Page count`, overview.pages, "pages"],
                  [gt`Versions`, overview.versions, null],
                ] as const
              ).map(([name, count, to]) => (
                <div key={name} className="flex flex-col items-start gap-1 rounded-xl border p-4">
                  <span className="text-muted-foreground">{name}</span>
                  <strong className="text-xl font-semibold">{count}</strong>
                  {to && (
                    <Button size="sm" variant="ghost" className="-ms-2.5" onClick={() => go(to)}>
                      {gt({ context: "verb, opens a section" })`Open`}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <section aria-live="polite" className="space-y-3">
        {section === "sources" ? (
          <>
            {heading(
              gt`Knowledge sources`,
              gt`Ahrena reads the connections you already have. It never asks for a token in the chat.`,
              <Button size="sm" onClick={startImport}>{gt`Import knowledge`}</Button>,
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(sourceLabels).map(([source, label]) => (
                <SourceCard key={source} label={label} start={startImport} />
              ))}
            </div>
          </>
        ) : section === "activity" ? (
          <>
            <Activity kind="retrieval" request={request} denied={denied} />
            <Activity kind="delivery" request={request} denied={denied} />
          </>
        ) : section === "review" ? (
          <>
            {heading(
              gt`Review`,
              gt`Suggestions from agents and imports wait here until you accept or reject them.`,
              <Button size="sm" variant="outline" onClick={startImport}>
                {gt`Import knowledge`}
              </Button>,
            )}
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
              layer={layer}
            />
          </>
        ) : result === undefined ? (
          <p>{gt`Loading…`}</p>
        ) : result?.status === "hits" ? (
          <>
            {!result.hits.length && !query ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border p-8 text-center">
                <BrainIcon className="size-6 text-muted-foreground" />
                <h2 className="font-medium">{gt`No pages yet`}</h2>
                <p className="text-muted-foreground">{gt`Import what you already know, or write the first page.`}</p>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" onClick={startImport}>{gt`Import knowledge`}</Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => open({ mode: "create" })}
                  >
                    {gt`New page`}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => open({ mode: "import" })}
                  >
                    {gt`Import Markdown`}
                  </Button>
                </div>
              </div>
            ) : section === "overview" ? (
              <>
                <MemoryBlock
                  title={gt`Recent`}
                  action={
                    <Button size="sm" variant="ghost" onClick={() => go("pages")}>
                      {gt`View all`}
                    </Button>
                  }
                >
                  {result.hits.slice(0, 3).map((hit) => (
                    <button
                      type="button"
                      disabled={busy}
                      className="flex w-full items-center gap-3 p-3 text-left hover:bg-muted focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                      key={JSON.stringify([hit.layer, hit.path])}
                      onClick={() => void read(hit.path, hit.layer)}
                    >
                      <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 grow wrap-anywhere">{hit.title || hit.path}</span>
                      <LayerBadge layer={hit.layer} />
                    </button>
                  ))}
                </MemoryBlock>
                {result.hits[0] && (
                  <MemoryBlock
                    title={gt`Neighborhood of the most recent page`}
                    description={gt`The direct links, without opening the Graph.`}
                  >
                    <div className="flex flex-wrap items-center gap-2 p-3">
                      <span className="min-w-0 grow wrap-anywhere">
                        {result.hits[0].title || result.hits[0].path}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-expanded={expanded}
                        onClick={() => expand(!expanded)}
                      >{gt`Graph preview`}</Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          const first = result.hits[0];
                          focusNode(first?.path ?? "");
                          setAnchorLayer(first?.layer);
                          go("graph");
                        }}
                      >
                        <NetworkIcon />
                        {gt`Explore`}
                      </Button>
                    </div>
                    {expanded && (
                      <div className="p-3">
                        <GraphPreview
                          key={result.hits[0].path}
                          path={result.hits[0].path}
                          layer={result.hits[0].layer}
                          request={request}
                          denied={denied}
                          busy={busy}
                          read={read}
                          navigate={(path) => {
                            focusNode(path);
                            setAnchorLayer(undefined);
                            go("graph");
                          }}
                        />
                      </div>
                    )}
                  </MemoryBlock>
                )}
              </>
            ) : (
              <div
                className={cn(
                  section === "pages" &&
                    reading &&
                    "grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
                )}
              >
                <div className="min-w-0 space-y-3">
                  <h2 className="font-medium">
                    {section === "graph"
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
                        aria-current={
                          reading?.path === hit.path && reading.layer === hit.layer
                            ? "true"
                            : undefined
                        }
                        className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-muted"
                        key={JSON.stringify([hit.layer, hit.path])}
                        onClick={() => {
                          if (section === "graph") {
                            focusNode(hit.path);
                            setAnchorLayer(hit.layer);
                          } else void read(hit.path, hit.layer);
                        }}
                      >
                        <BrainIcon className="size-4 shrink-0" />
                        <span className="min-w-0 grow wrap-anywhere">{hit.title || hit.path}</span>
                        <LayerBadge layer={hit.layer} />
                      </button>
                    ))}
                  </div>
                </div>
                {section === "pages" && reading && (
                  <PageReader
                    page={reading}
                    busy={busy}
                    compare={() => void compare(reading)}
                    edit={() => open({ mode: "edit", page: reading })}
                    remove={() => open({ mode: "delete", page: reading })}
                  />
                )}
              </div>
            )}
          </>
        ) : result?.status === "relations" && result.path === anchor ? (
          <>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => focusNode("")}
            >{gt`Back`}</Button>
            <MemoryGraph
              data={result}
              navigate={(path) => {
                focusNode(path);
                setAnchorLayer(undefined);
              }}
              read={read}
              busy={busy}
            />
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
            show(null);
            reload(refresh + 1);
          }}
        />
      )}
    </>
  );
}

function SourceCard({ label, start }: { label: string; start: () => void }) {
  const gt = useGT();
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-xs font-medium"
        >
          {label.slice(0, 2)}
        </span>
        <h3 id={id} className="min-w-0 grow font-medium wrap-anywhere">
          {label}
        </h3>
      </div>
      <div className="mt-auto">
        <Button size="sm" variant="outline" onClick={start}>
          {gt({ context: "verb, starts a knowledge import" })`Import`}
        </Button>
      </div>
    </section>
  );
}

function PageReader({
  page,
  busy,
  compare,
  edit,
  remove,
}: {
  page: Page;
  busy: boolean;
  compare: () => void;
  edit: () => void;
  remove: () => void;
}) {
  const gt = useGT();
  const { title, body } = splitPage(page);
  const editable = page.path.startsWith("notes/");
  return (
    <article aria-label={title} className="min-w-0 space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="grow text-base font-semibold wrap-anywhere">{title}</h2>
        <LayerBadge layer={page.layer} />
      </div>
      <p className="text-muted-foreground">
        {gt`Origin`} · <OriginLabel origin={page.origin} />
      </p>
      <MemoryMarkdown text={body} />
      {!editable && <p className="text-muted-foreground">{gt`Read only`}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={compare}>
          {gt`Compare versions`}
        </Button>
        {editable && (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={edit}>
              {gt`Edit`}
            </Button>
            <Button size="sm" variant="ghost-destructive" disabled={busy} onClick={remove}>
              {gt`Delete`}
            </Button>
          </>
        )}
      </div>
    </article>
  );
}

function OriginLabel({ origin }: { origin: Page["origin"] }) {
  const gt = useGT();
  return {
    manual: gt`Manual`,
    markdown: "Markdown",
    proposal: gt`Suggestion`,
    unknown: gt`Unknown`,
  }[origin];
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
  const [history, setHistory] = useState(initial.history);
  const [layer, setLayer] = useState<OwnedMemoryLayer>("global");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const contentId = useId();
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
          {mode === "create" && <LayerPicker layer={layer} disabled={busy} change={setLayer} />}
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
            <div className="space-y-1">
              <div className="flex min-h-8 items-center justify-between gap-2">
                <label htmlFor={contentId}>{gt`Content`}</label>
                {writing && !busy && (
                  <Dictate
                    apply={(text) => setBody((current) => (current ? current + "\n" + text : text))}
                  />
                )}
              </div>
              <Textarea
                id={contentId}
                disabled={busy}
                rows={9}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </div>
          )}
          {writing && (
            <section aria-label={gt`Preview`} className="space-y-1">
              <h3 className="text-xs text-muted-foreground">{gt`Preview`}</h3>
              <div className="rounded-lg border p-3">
                <MemoryMarkdown text={body} />
              </div>
            </section>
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
                {gt`Origin`} · <OriginLabel origin={page.origin} />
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
                    ? {
                        kind: "edit",
                        path: page.path,
                        revision: page.revision,
                        body: markdown,
                        ...layered(page.layer),
                      }
                    : { kind: "create", path: `notes/${randomUUID()}.md`, body: markdown, layer },
                )
              }
            >{gt`Save`}</Button>
          )}
          {page && mode === "read" && (
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void submit({ kind: "history", path: page.path, ...layered(page.layer) })
                }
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
                  ...layered(page.layer),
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
  layer?: OwnedMemoryLayer,
) {
  const [responseState, set] = useState<{ attempt: number; response: OwnedMemoryResult | null }>();
  const [attempt, reload] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the active view with its scoped server resource
  useEffect(() => {
    let active = true;
    void boundedRequest(
      request,
      kind === "relations" ? { kind, path, ...layered(layer) } : { kind, ...layered(layer) },
    ).then((response) => {
      if (!active) return;
      if (response?.status === "denied") denied();
      else set({ attempt, response });
    });
    return () => {
      active = false;
    };
  }, [request, denied, kind, path, layer, attempt]);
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
    <MemoryBlock
      title={retrieved ? gt`Retrieved pages` : gt`Accepted by adapter`}
      description={
        retrieved ? gt`What agents looked up in memory.` : gt`What reached the provider.`
      }
    >
      {result?.status === "activity" &&
      result.stage === (retrieved ? "retrieval" : "adapterAccepted") ? (
        result.events.length ? (
          result.events.map((event) => (
            <div key={event.lookupId} className="flex flex-wrap justify-between gap-2 p-3">
              <time className="font-mono">{new Date(event.at).toLocaleString(locale)}</time>
              <span className="text-muted-foreground">
                {gt`Page count`} · {event.pageCount}
              </span>
            </div>
          ))
        ) : (
          <p className="p-3 text-muted-foreground">{gt`No activity yet`}</p>
        )
      ) : (
        <div className="p-3">
          <ResourceStatus loading={result === undefined} retry={retry} />
        </div>
      )}
    </MemoryBlock>
  );
}

function Suggestions(
  props: ResourceProps & {
    busy: boolean;
    layer: OwnedMemoryLayer;
    review: (revision: string, decision: "accept" | "reject") => Promise<void>;
  },
) {
  const gt = useGT();
  const { busy, review } = props;
  const { result, retry } = useResource(props, "suggestions", "", props.layer);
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

function GraphPreview(
  props: ResourceProps &
    GraphActions & { path: string; layer: OwnedMemoryLayer | undefined; busy: boolean },
) {
  const { result, retry } = useResource(props, "relations", props.path, props.layer);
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
        <MemoryDictationDialog
          project={project}
          label={label}
          search={search}
          limit={search ? 256 : 64000}
          apply={apply}
          close={() => show(false)}
        />
      )}
    </>
  );
}

function LayerPicker({
  layer,
  disabled,
  change,
}: {
  layer: OwnedMemoryLayer;
  disabled: boolean;
  change: (layer: OwnedMemoryLayer) => void;
}) {
  const gt = useGT();
  const project = useContext(ProjectContext);
  const title = gt`Save to`;
  const options = [
    ["global", gt`Global`, gt`Read in every project of this environment.`],
    [
      "project",
      project ? gt`Project · ${project.title}` : gt`Project`,
      gt`Read only in this project.`,
    ],
  ] as const;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2">{title}</legend>
      <RadioGroup
        aria-label={title}
        value={layer}
        disabled={disabled}
        onValueChange={(value) => change(value === "project" ? "project" : "global")}
      >
        {options.map(([value, label, description]) => (
          <label
            key={value}
            className="flex items-start gap-2 rounded-lg border p-3 has-data-checked:border-primary"
          >
            <Radio value={value} aria-label={label} />
            <span>
              <span className="block font-medium">{label}</span>
              <span className="block text-muted-foreground">{description}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

// Memory pages may come from imports, so raw HTML stays text.
function MemoryMarkdown({ text }: { text: string }) {
  return (
    <ChatMarkdown text={text} cwd={undefined} parseRawHtml={false} className="wrap-anywhere" />
  );
}

function MemoryServiceStatus({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const label = useMemoryServiceLabel();
  const result = useAtomValue(serverEnvironment.ownedMemoryStatus({ environmentId, input: {} }));
  return (
    <span role="status" className="truncate">
      {AsyncResult.isSuccess(result)
        ? label(result.value.state)
        : AsyncResult.isFailure(result)
          ? gt`Unavailable`
          : gt`Loading…`}
    </span>
  );
}
