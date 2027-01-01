import { useAtomValue } from "@effect/atom-react";
import { useState, type ReactElement } from "react";
import { useGT } from "gt-react";
import { CheckIcon, LibraryIcon, SearchIcon } from "lucide-react";
import {
  DEFAULT_AUTO_DISPLAY_NAME,
  DEFAULT_FRAMEWORK_AGENT,
  EMPTY_AGENT_FILTERS,
  matchesAgentFilters,
  ATHENA_FRAMEWORK_AGENT,
  AHRENA_AUTO_ID,
  FRAMEWORK_AGENTS,
  FRAMEWORK_REVISION,
  supportsFrameworkAgents,
  type EnvironmentId,
  type ProjectId,
  type FrameworkAgentSelection,
} from "@t3tools/contracts";
import type { ChatComposerProps } from "./ChatComposer";
import { agentDraftKey, useFrameworkAgentDrafts } from "../../frameworkAgentDrafts";
import { AgentFilters } from "../AgentFilters";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { threadEnvironment } from "../../state/threads";
import { serverEnvironment } from "../../state/server";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AgentAvatar } from "../AgentAvatar";
import { AgentPromptDialog } from "./AgentPromptDialog";
import { AgentSkills, SkillShelf } from "./AgentShelfSkills";
import { ComposerControl } from "./ComposerControl";
import { cn } from "~/lib/utils";

type AgentId = FrameworkAgentSelection["id"] | null;

const nameOf = (id: string | null, autoName: string) => {
  if (id === AHRENA_AUTO_ID) return autoName;
  const name = FRAMEWORK_AGENTS.find((agent) => agent.id === id)?.name;
  return name ? name[0]!.toUpperCase() + name.slice(1) : "Ahrena";
};
const selectionOf = (id: AgentId): FrameworkAgentSelection | null =>
  id ? { id, revision: FRAMEWORK_REVISION } : null;

export function AgentShelf(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  thread: ChatComposerProps["activeThread"];
  target: ChatComposerProps["composerDraftTarget"];
  routeKind: ChatComposerProps["routeKind"];
  provider: string;
  busy: boolean;
  compact: boolean;
  autoName?: string;
}): ReactElement {
  const gt = useGT();
  const autoName = props.autoName ?? DEFAULT_AUTO_DISPLAY_NAME;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"agents" | "skills">("agents");
  const [picked, setPicked] = useState<AgentId>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [filters, setFilters] = useState(EMPTY_AGENT_FILTERS);
  const filtersEnabled = useClientSettings((settings) => settings.agentFiltersEnabled);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const catalogEnabled = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.frameworkAgentCatalogEnabled,
  );
  const autoEnabled = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.frameworkAutoEnabled,
  );
  const defaults = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.frameworkAgentDefaults,
  );
  const key = agentDraftKey(props.target);
  const draft = useFrameworkAgentDrafts((state) => state.selections[key]);
  const setDraft = useFrameworkAgentDrafts((state) => state.setSelection);
  const isDraft = typeof props.target === "string" || props.routeKind === "draft";
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const serverSupported = config?.frameworkCatalogRevision === FRAMEWORK_REVISION;
  const autoSupported = config?.frameworkAutoVersion === 1 && autoEnabled;
  const supported =
    supportsFrameworkAgents(props.provider, config?.frameworkUniversalVersion === 1) &&
    serverSupported &&
    catalogEnabled;
  const projectDefault =
    props.projectId && defaults && Object.hasOwn(defaults, props.projectId)
      ? defaults[props.projectId]
      : undefined;
  const current = isDraft
    ? draft !== undefined
      ? draft
      : projectDefault !== undefined
        ? projectDefault
        : supported
          ? autoSupported
            ? DEFAULT_FRAMEWORK_AGENT
            : ATHENA_FRAMEWORK_AGENT
          : null
    : props.thread?.agentSelection;
  const currentId = current?.id ?? null;
  const displayId = currentId;
  const currentAgent = FRAMEWORK_AGENTS.find((agent) => agent.id === displayId);
  const selected = FRAMEWORK_AGENTS.find((agent) => agent.id === picked);
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    label: "change agent",
  });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "agent project default");
  const blocked =
    saving ||
    props.busy ||
    (picked !== null && !supported) ||
    (picked === AHRENA_AUTO_ID && !autoSupported);
  const openShelf = () => {
    setPicked(currentId);
    setSearch("");
    setCategory("all");
    setFilters(EMPTY_AGENT_FILTERS);
    setFeedback(null);
    setView("agents");
    setOpen(true);
  };
  const apply = async () => {
    if (blocked) return;
    setSaving(true);
    setFeedback(null);
    try {
      const selection = selectionOf(picked);
      if (isDraft) {
        setDraft(key, selection);
        setOpen(false);
        setSaving(false);
        return;
      }
      if (typeof props.target === "string") {
        setSaving(false);
        return;
      }
      const result = await updateMetadata({
        environmentId: props.environmentId,
        input: { threadId: props.target.threadId, agentSelection: selection },
      });
      if (result._tag === "Success") setOpen(false);
      else setFeedback(gt`Could not save the agent. Try again.`);
    } catch {
      setFeedback(gt`Could not save the agent. Try again.`);
    }
    setSaving(false);
  };
  const makeDefault = async () => {
    if (blocked || !props.projectId) return;
    setSaving(true);
    setFeedback(null);
    try {
      const result = await updateSettings({
        environmentId: props.environmentId,
        input: { patch: { frameworkAgentDefaults: { [props.projectId]: selectionOf(picked) } } },
      });
      setFeedback(
        result._tag === "Success"
          ? gt`Default saved for new chats in this project.`
          : gt`Could not save the default. Try again.`,
      );
    } catch {
      setFeedback(gt`Could not save the agent. Try again.`);
    }
    setSaving(false);
  };
  const agents = FRAMEWORK_AGENTS.filter((agent) => {
    const match = `${agent.name} ${agent.role} ${agent.description}`
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase());
    return (
      match &&
      (filtersEnabled
        ? matchesAgentFilters(agent, filters)
        : category === "all" ||
          (category === "coordination"
            ? /lead|manager|orchestrator/.test(agent.role)
            : category === "build"
              ? /engineer|implementer|author|designer/.test(agent.role)
              : /specialist|guardian|devops|fixer/.test(agent.role)))
    );
  }).toSorted((a, b) =>
    a.name === "athena" ? -1 : b.name === "athena" ? 1 : a.name.localeCompare(b.name),
  );
  return (
    <>
      <ComposerControl
        size={props.compact ? "xs" : "sm"}
        onClick={openShelf}
        aria-label={gt`Open agent shelf`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="ahrena-agent-trigger"
      >
        {currentAgent ? (
          <AgentAvatar
            environmentId={props.environmentId}
            name={currentAgent.name}
            size={24}
            className="size-6 shrink-0 rounded-full object-cover"
          />
        ) : currentId === AHRENA_AUTO_ID ? (
          <AgentAvatar
            environmentId={props.environmentId}
            name="auto"
            size={24}
            className="size-6 shrink-0 rounded-full object-cover"
          />
        ) : (
          <LibraryIcon aria-hidden="true" />
        )}
        <span>{currentId === AHRENA_AUTO_ID && currentAgent ? gt`Auto` : gt`Agents`}</span>
        <span className="max-w-32 truncate">· {nameOf(displayId, autoName)}</span>
      </ComposerControl>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="w-[min(960px,calc(100vw-2rem))] max-w-none!">
          <DialogHeader>
            <DialogTitle>{gt`Agent shelf`}</DialogTitle>
            <DialogDescription>
              {view === "skills"
                ? gt`See the skills of each specialty and which agents load each one.`
                : gt`Choose who works in this chat. Your account, model and conversation stay in place.`}
            </DialogDescription>
            <ToggleGroup
              aria-label={gt`Shelf view`}
              className="mt-1"
              value={[view]}
              onValueChange={(value) => {
                const next = value[0];
                if (next === "agents" || next === "skills") setView(next);
              }}
            >
              <Toggle value="agents">{gt`Agents`}</Toggle>
              <Toggle value="skills">{gt`Skills`}</Toggle>
            </ToggleGroup>
          </DialogHeader>
          <div className="flex min-h-0 flex-col gap-4 px-6 pb-4">
            {view === "skills" ? (
              <SkillShelf environmentId={props.environmentId} />
            ) : (
              <>
                <InputGroup>
                  <InputGroupAddon>
                    <SearchIcon />
                  </InputGroupAddon>
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={gt`Search agents or specialties`}
                    aria-label={gt`Search agents or specialties`}
                  />
                </InputGroup>
                {filtersEnabled ? (
                  <AgentFilters value={filters} onChange={setFilters} />
                ) : (
                  <div className="flex flex-wrap gap-2" aria-label={gt`Agent categories`}>
                    {(
                      [
                        ["all", gt`All`],
                        ["coordination", gt`Coordination`],
                        ["build", gt`Build`],
                        ["specialists", gt`Specialists`],
                      ] as const
                    ).map(([value, label]) => (
                      <Button
                        key={value}
                        size="sm"
                        variant="outline"
                        aria-pressed={category === value}
                        onClick={() => setCategory(value)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                )}
                <div className="grid min-h-0 gap-5 md:grid-cols-[minmax(0,1fr)_260px]">
                  <div
                    className="grid max-h-[44vh] content-start gap-3 overflow-y-auto p-0.5 sm:grid-cols-2"
                    role="group"
                    aria-label={gt`Available agents`}
                  >
                    <button
                      type="button"
                      className={cn(
                        "ahrena-agent-card sm:col-span-2",
                        picked === AHRENA_AUTO_ID && "ahrena-agent-card-selected",
                      )}
                      aria-pressed={picked === AHRENA_AUTO_ID}
                      disabled={!supported || !autoSupported}
                      onClick={() => {
                        setPicked(AHRENA_AUTO_ID);
                        setFeedback(null);
                      }}
                    >
                      <span className="flex items-center gap-3">
                        <AgentAvatar
                          environmentId={props.environmentId}
                          name="auto"
                          size={40}
                          className="size-10 shrink-0 rounded-lg object-cover"
                        />
                        <strong>{autoName}</strong>
                      </span>
                      <span className="text-xs leading-relaxed text-muted-foreground">{gt`Choose and delegate to the right agent for each step, preserving context.`}</span>
                    </button>
                    {filtersEnabled && agents.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{gt`No agents match these filters.`}</p>
                    ) : null}
                    {agents.map((agent) => (
                      <button
                        type="button"
                        key={agent.id}
                        className={cn(
                          "ahrena-agent-card",
                          picked === agent.id && "ahrena-agent-card-selected",
                        )}
                        aria-pressed={picked === agent.id}
                        onClick={() => {
                          setPicked(agent.id);
                          setFeedback(null);
                        }}
                      >
                        <span className="flex items-center gap-3">
                          <AgentAvatar
                            environmentId={props.environmentId}
                            name={agent.name}
                            size={40}
                            loading="lazy"
                            className="size-10 shrink-0 rounded-lg object-cover"
                          />
                          <span className="flex min-w-0 flex-1 flex-col gap-1">
                            <strong>{nameOf(agent.id, autoName)}</strong>
                            <span className="ahrena-agent-role">
                              {agent.role.replaceAll("-", " ")}
                            </span>
                          </span>
                          {picked === agent.id && (
                            <CheckIcon className="size-4 shrink-0 text-primary" />
                          )}
                        </span>
                        <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {agent.description}
                        </span>
                      </button>
                    ))}
                    {!filtersEnabled && agents.length === 0 && (
                      <p className="col-span-full py-6 text-center text-sm text-muted-foreground">{gt`No agents found.`}</p>
                    )}
                    <button
                      type="button"
                      className={cn(
                        "ahrena-agent-card sm:col-span-2",
                        picked === null && "ahrena-agent-card-selected",
                      )}
                      aria-pressed={picked === null}
                      onClick={() => {
                        setPicked(null);
                        setFeedback(null);
                      }}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <strong>{gt`Ahrena · compatibility`}</strong>
                        {picked === null && <CheckIcon className="size-4 text-primary" />}
                      </span>
                      <span className="text-xs leading-relaxed text-muted-foreground">{gt`Standard Ahrena behavior, with the native provider agents and tools.`}</span>
                    </button>
                  </div>
                  <aside
                    // The panel scrolls as a whole, so keyboard users need to reach it.
                    tabIndex={0}
                    className="min-w-0 space-y-3 rounded-xl border border-border p-4 md:max-h-[44vh] md:overflow-y-auto"
                  >
                    <p className="text-xs text-muted-foreground">{gt`Selected agent`}</p>
                    <div className="flex items-center gap-3">
                      {picked === AHRENA_AUTO_ID && (
                        <AgentAvatar
                          environmentId={props.environmentId}
                          name="auto"
                          size={48}
                          className="size-12 shrink-0 rounded-lg object-cover"
                        />
                      )}
                      {selected && (
                        <AgentAvatar
                          environmentId={props.environmentId}
                          name={selected.name}
                          size={48}
                          className="size-12 shrink-0 rounded-lg object-cover"
                        />
                      )}
                      <div className="min-w-0">
                        <h3 className="text-xl font-semibold">{nameOf(picked, autoName)}</h3>
                        {selected && (
                          <p className="ahrena-agent-role">{selected.role.replaceAll("-", " ")}</p>
                        )}
                      </div>
                    </div>
                    <p
                      tabIndex={0}
                      className="max-h-36 overflow-y-auto text-sm leading-relaxed text-muted-foreground"
                    >
                      {picked === AHRENA_AUTO_ID
                        ? gt`Choose and delegate to the right agent for each step, preserving context.`
                        : (selected?.description ??
                          gt`Use the standard Ahrena instructions without an Ahrena role.`)}
                    </p>
                    {picked === AHRENA_AUTO_ID && (
                      <AgentPromptDialog name="auto" source={`${autoName} · global instructions`} />
                    )}
                    {selected && (
                      <AgentPromptDialog
                        key={selected.id}
                        name={selected.name}
                        source={selected.source}
                      />
                    )}
                    <AgentSkills agentId={picked} />
                    <p className="text-xs leading-relaxed text-muted-foreground">{gt`The change applies to the next turn. History and files are preserved.`}</p>
                    {selected && (
                      <p className="text-xs text-muted-foreground">
                        {gt`Versioned Ahrena Framework`} · {FRAMEWORK_REVISION.slice(0, 7)}
                      </p>
                    )}
                  </aside>
                </div>
                {props.busy && (
                  <p
                    role="status"
                    className="text-sm text-muted-foreground"
                  >{gt`Finish or stop the current turn before changing the agent.`}</p>
                )}
                {(!catalogEnabled || !autoEnabled) && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {!catalogEnabled
                      ? gt`New agent selections are disabled in this environment’s Settings → Labs. Existing chats and saved choices are preserved.`
                      : gt`New Auto selections are disabled in this environment’s Settings → Labs. Existing Auto chats continue.`}
                  </p>
                )}
                {!serverSupported && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {gt`Update Ahrena Code on this environment to use this agent catalog. The connected server cannot save these roles yet.`}
                  </p>
                )}
                {!supportsFrameworkAgents(
                  props.provider,
                  config?.frameworkUniversalVersion === 1,
                ) &&
                  picked !== null && (
                    <p
                      role="status"
                      className="text-sm text-muted-foreground"
                    >{gt`Ahrena roles currently support Claude and Codex. Select Ahrena compatibility for this provider.`}</p>
                  )}
                {feedback && (
                  <p role="status" className="text-sm">
                    {feedback}
                  </p>
                )}
              </>
            )}
          </div>
          {view === "agents" && (
            <DialogFooter>
              <Button
                variant="outline"
                disabled={blocked || !props.projectId}
                onClick={() => void makeDefault()}
              >{gt`Make project default`}</Button>
              <Button disabled={blocked} onClick={() => void apply()}>
                {saving ? gt`Saving…` : gt`Use in this chat`}
              </Button>
            </DialogFooter>
          )}
        </DialogPopup>
      </Dialog>
    </>
  );
}
