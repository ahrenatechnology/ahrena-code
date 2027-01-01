import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { part, plural, useGT } from "gt-react";
import { ArrowLeftIcon, CheckIcon, SearchIcon, XIcon } from "lucide-react";
import {
  AHRENA_AUTO_ID,
  type AgentFacet,
  type EnvironmentId,
  type SkillLoad,
} from "@t3tools/contracts";
import { AgentAvatar } from "../AgentAvatar";
import { agentFacetLabel } from "../AgentFilters";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { MiddleTruncate } from "../ui/middle-truncate";
import { cn } from "~/lib/utils";
import {
  agentDisplayName,
  agentSkillNames,
  skillGroups,
  skillLoaders,
  type ShelfSkill,
} from "./agentShelfSkills.logic";

function LoadGroup(props: { title: string; hint: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-xs font-semibold">{props.title}</h4>
      <p className="text-xs text-muted-foreground">{props.hint}</p>
      {props.children}
    </div>
  );
}

function LoadGroups<T>(props: {
  groups: SkillLoad<T>;
  render: (items: ReadonlyArray<T>) => ReactNode;
}): ReactElement {
  const gt = useGT();
  const { always, byWork } = props.groups;
  return (
    <>
      {always.length > 0 && (
        <LoadGroup
          title={gt`Always · ${{ count: always.length }}`}
          hint={gt`The agent loads it every time.`}
        >
          {props.render(always)}
        </LoadGroup>
      )}
      {byWork.length > 0 && (
        <LoadGroup
          title={gt`By the work · ${{ count: byWork.length }}`}
          hint={gt`Only when the task calls for it.`}
        >
          {props.render(byWork)}
        </LoadGroup>
      )}
    </>
  );
}

/** The skills section of the selected agent panel. `null` is Ahrena compatibility. */
export function AgentSkills(props: { agentId: string | null }): ReactElement {
  const gt = useGT();
  const names = props.agentId ? agentSkillNames(props.agentId) : { always: [], byWork: [] };
  const count = names.always.length + names.byWork.length;
  return (
    <section className="flex flex-col gap-2.5 border-t border-border pt-3">
      <p className="text-sm font-semibold">
        {count > 0
          ? gt`${plural({ count }, { one: part`${{ count }} skill`, other: part`${{ count }} skills` })}`
          : gt`Skills`}
      </p>
      {count > 0 ? (
        <LoadGroups
          groups={names}
          render={(items) => (
            <ul className="flex flex-col gap-0.5">
              {items.map((name) => (
                <li key={name} className="truncate text-sm leading-5.5">
                  {name}
                </li>
              ))}
            </ul>
          )}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {props.agentId === AHRENA_AUTO_ID
            ? gt`Auto has no skills of its own. Each step uses those of the agent it picks.`
            : gt`Without an Ahrena role, there are no agent skills to list.`}
        </p>
      )}
    </section>
  );
}

function loaderCount(gt: ReturnType<typeof useGT>, count: number) {
  return count === 0
    ? gt`No agent loads this skill`
    : gt`${plural({ count }, { one: part`${{ count }} agent`, other: part`${{ count }} agents` })}`;
}

function SkillCard(props: {
  skill: ShelfSkill;
  selected: boolean;
  onSelect: (element: HTMLButtonElement) => void;
}): ReactElement {
  const gt = useGT();
  const loaders = skillLoaders(props.skill);
  const countId = `${props.skill.id}-loaders`;
  return (
    <button
      type="button"
      className={cn(
        "ahrena-agent-card h-19 justify-center gap-1.5 py-3.5",
        props.selected && "ahrena-agent-card-selected",
      )}
      aria-pressed={props.selected}
      aria-label={props.skill.name}
      aria-describedby={countId}
      onClick={(event) => props.onSelect(event.currentTarget)}
    >
      <strong className="flex min-w-0">
        <MiddleTruncate value={props.skill.name} />
      </strong>
      <span
        id={countId}
        className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
      >
        <span className="truncate">
          {loaderCount(gt, loaders.always.length + loaders.byWork.length)}
        </span>
        {props.selected && <CheckIcon className="size-4 shrink-0 text-primary" />}
      </span>
    </button>
  );
}

function SelectedSkill(props: {
  skill: ShelfSkill | undefined;
  label: string;
  environmentId: EnvironmentId;
}): ReactElement {
  const gt = useGT();
  if (!props.skill) {
    return (
      <p className="text-sm text-muted-foreground">{gt`Select a skill to see which agents load it.`}</p>
    );
  }
  const loaders = skillLoaders(props.skill);
  const count = loaders.always.length + loaders.byWork.length;
  return (
    <>
      <div>
        <h3 className="text-lg font-semibold break-all">{props.skill.name}</h3>
        <p className="ahrena-agent-role">{props.label}</p>
      </div>
      {count > 0 ? (
        <>
          <p className="text-sm font-semibold">{loaderCount(gt, count)}</p>
          <LoadGroups
            groups={loaders}
            render={(agents) => (
              <ul className="flex flex-col gap-1.5">
                {agents.map((agent) => (
                  <li key={agent.id} className="flex items-center gap-2 text-sm">
                    <AgentAvatar
                      environmentId={props.environmentId}
                      name={agent.name}
                      size={24}
                      loading="lazy"
                      className="size-6 shrink-0 rounded-full object-cover"
                    />
                    <span>{agentDisplayName(agent)}</span>
                  </li>
                ))}
              </ul>
            )}
          />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{loaderCount(gt, 0)}</p>
      )}
    </>
  );
}

/** The skills view of the agent shelf: every skill by specialty, and who loads the selected one. */
export function SkillShelf(props: { environmentId: EnvironmentId }): ReactElement {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const labelOf = (specialty: AgentFacet) => agentFacetLabel(gt, specialty.id, specialty.label);
  const groups = skillGroups(search, labelOf);
  const selectedGroup = groups.find((group) =>
    group.skills.some((skill) => skill.id === selectedId),
  );
  const selected = selectedGroup?.skills.find((skill) => skill.id === selectedId);
  const clearSearch = () => {
    setSearch("");
    searchField.current?.focus();
  };
  const select = (skill: ShelfSkill, element: HTMLButtonElement) => {
    opener.current = element;
    setSelectedId(skill.id);
    setPanelOpen(true);
  };
  const backToSkills = () => {
    flushSync(() => setPanelOpen(false));
    opener.current?.focus();
  };
  const searchLabel = gt`Search skills, specialties or agents`;
  return (
    <>
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <Input
          ref={searchField}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={searchLabel}
          aria-label={searchLabel}
        />
        {search && (
          <InputGroupAddon align="inline-end">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Erase the search text`}
              onClick={clearSearch}
            >
              <XIcon />
            </Button>
          </InputGroupAddon>
        )}
      </InputGroup>
      {groups.length === 0 ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>{gt`No skills found`}</EmptyTitle>
            <EmptyDescription>{gt`Search by the name of a skill, a specialty or an agent.`}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={clearSearch}>
              {gt`Clear search`}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="grid min-h-0 gap-5 md:grid-cols-[minmax(0,1fr)_260px]">
          <div
            className={cn(
              "flex max-h-[44vh] flex-col gap-5 overflow-y-auto p-0.5",
              panelOpen && "max-md:hidden",
            )}
            role="group"
            aria-label={gt`Skills by specialty`}
          >
            {groups.map((group) => (
              <section key={group.specialty.id}>
                <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold">
                  {group.label}
                  <span aria-hidden="true" className="h-px flex-1 bg-border" />
                  <span className="font-normal text-muted-foreground">
                    {gt`${plural(
                      { count: group.skills.length },
                      {
                        one: part`${{ count: group.skills.length }} skill`,
                        other: part`${{ count: group.skills.length }} skills`,
                      },
                    )}`}
                  </span>
                </h3>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
                  {group.skills.map((skill) => (
                    <SkillCard
                      key={skill.id}
                      skill={skill}
                      selected={skill.id === selected?.id}
                      onSelect={(element) => select(skill, element)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
          {panelOpen && (
            <Button variant="outline" size="sm" className="w-fit md:hidden" onClick={backToSkills}>
              <ArrowLeftIcon />
              {gt`Back to skills`}
            </Button>
          )}
          <aside
            aria-live="polite"
            className={cn(
              "flex min-w-0 flex-col gap-2.5 self-start rounded-xl border border-border p-4",
              !panelOpen && "max-md:hidden",
            )}
          >
            <p className="text-xs text-muted-foreground">{gt`Selected skill`}</p>
            <SelectedSkill
              skill={selected}
              label={selectedGroup ? selectedGroup.label : ""}
              environmentId={props.environmentId}
            />
          </aside>
        </div>
      )}
    </>
  );
}
