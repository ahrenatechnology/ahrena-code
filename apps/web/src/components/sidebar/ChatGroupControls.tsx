import type { ScopedProjectRef } from "@t3tools/contracts";
import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { useGT } from "gt-react";
import {
  AlarmClockIcon,
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotIcon,
  EllipsisIcon,
  PlusIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
} from "lucide-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import {
  chatStatus,
  PINNED_CHAT_GROUP_ID,
  type ChatGroup,
  type ChatListSort,
  type ChatStatus,
  type ChatStatusFilter,
} from "../../sidebarChatGroups";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuRadioGroup, MenuRadioItem } from "../ui/menu";
import { cn, randomUUID } from "../../lib/utils";

const icons = {
  attention: CircleAlertIcon,
  working: CircleDotIcon,
  snoozed: AlarmClockIcon,
  settled: CheckIcon,
  idle: CircleDashedIcon,
  problem: CircleAlertIcon,
};
function useChatStatusLabels() {
  const gt = useGT();
  return {
    attention: gt`Needs you`,
    working: gt`Working`,
    snoozed: gt`Snoozed`,
    settled: gt`Settled`,
    idle: gt`Idle`,
    problem: gt`Issues`,
  };
}
function ChatSortMenu(props: { value: ChatListSort; onChange: (value: ChatListSort) => void }) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt({ context: "chat list order" })`Sort`}
            className="relative"
          />
        }
      >
        <ArrowUpDownIcon aria-hidden />
        {props.value === "recent" ? (
          <span
            data-sort-changed
            aria-hidden
            className="absolute top-1 right-1 size-1 rounded-full bg-primary"
          />
        ) : null}
      </MenuTrigger>
      <MenuPopup align="end" width="content">
        <MenuRadioGroup
          value={props.value}
          onValueChange={(value) => {
            if (value === "group" || value === "recent") props.onChange(value);
          }}
        >
          <MenuRadioItem value="group" closeOnClick>
            {gt({ context: "chat list order" })`By group`}
          </MenuRadioItem>
          <MenuRadioItem value="recent" closeOnClick>
            {gt({ context: "chat list order" })`Most recent`}
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function ChatStatusTabs(props: {
  value: ChatStatusFilter;
  onChange: (value: ChatStatusFilter) => void;
  threads: readonly EnvironmentThreadShell[];
  settledCount: number;
  now: string;
  sort: ChatListSort;
  onSortChange: (value: ChatListSort) => void;
}) {
  const gt = useGT();
  const labels = useChatStatusLabels();
  const keys = ["attention", "working", "idle"] as const;
  const moreKeys = ["snoozed", "settled", "problem"] as const;
  const moreSelected = moreKeys.find((key) => key === props.value);
  const loadedSettled = props.threads.filter(
    (thread) => thread.settledOverride === "settled",
  ).length;
  const countFor = (key: ChatStatus) =>
    props.threads.filter((thread) => chatStatus(thread, props.now) === key).length +
    (key === "settled" ? Math.max(0, props.settledCount - loadedSettled) : 0);
  const rowSelected = keys.some((key) => key === props.value);
  return (
    <div className="@container mx-2 mb-2 pt-2">
      <div className="flex min-w-0 items-stretch gap-1 border-b border-sidebar-border">
        <div
          role="toolbar"
          aria-label={gt`Thread status`}
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto @max-[15rem]:gap-0"
        >
          {keys.map((key, index) => (
            <button
              key={key}
              type="button"
              aria-pressed={props.value === key}
              tabIndex={props.value === key || (!rowSelected && index === 0) ? 0 : -1}
              onClick={() => props.onChange(props.value === key ? "all" : key)}
              onKeyDown={(event) => {
                const next =
                  event.key === "ArrowRight"
                    ? (index + 1) % keys.length
                    : event.key === "ArrowLeft"
                      ? (index + keys.length - 1) % keys.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? keys.length - 1
                          : null;
                if (next === null) return;
                event.preventDefault();
                const buttons =
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button");
                buttons?.[next]?.focus();
              }}
              className={cn(
                "flex min-w-0 grow items-center justify-center gap-1 border-b-2 border-transparent px-1 py-2 text-2xs text-muted-foreground @max-[15rem]:px-0.5 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                props.value === key && "border-warning text-warning-foreground",
              )}
            >
              <span className="truncate">{key === "attention" ? gt`Attention` : labels[key]}</span>
              <span className="shrink-0 text-2xs tabular-nums @max-[15rem]:sr-only">
                {countFor(key)}
              </span>
            </button>
          ))}
        </div>
        <div
          className={cn(
            "flex items-center border-b-2 border-transparent",
            moreSelected && "border-warning",
          )}
        >
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost" size="compact" aria-label={gt`More status filters`} />
              }
            >
              {gt`More`}
              {moreSelected ? <span className="sr-only">{labels[moreSelected]}</span> : null}
              <ChevronDownIcon aria-hidden className="@max-[15rem]:hidden" />
            </MenuTrigger>
            <MenuPopup align="end" width="content">
              <MenuRadioGroup
                value={props.value}
                onValueChange={(value) => {
                  if (moreKeys.some((key) => key === value))
                    props.onChange(value as ChatStatusFilter);
                }}
              >
                {moreKeys.map((key) => {
                  const Icon = icons[key];
                  return (
                    <MenuRadioItem key={key} value={key} closeOnClick>
                      <span className="flex items-center gap-2">
                        <Icon aria-hidden />
                        <span>{labels[key]}</span>
                        <span className="ml-auto pl-3 text-2xs tabular-nums text-muted-foreground">
                          {countFor(key)}
                        </span>
                      </span>
                    </MenuRadioItem>
                  );
                })}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        </div>
        <ChatSortMenu value={props.sort} onChange={props.onSortChange} />
      </div>
      {moreSelected ? (
        <div className="flex items-center gap-1 pt-1 text-xs text-muted-foreground" role="status">
          {labels[moreSelected]}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Clear status filter`}
            onClick={() => props.onChange("all")}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function GroupEditor(props: { group?: ChatGroup; open: boolean; onClose: () => void }) {
  const gt = useGT();
  const [name, setName] = useState(props.group?.name ?? "");
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{props.group ? gt`Rename group` : gt`New group`}</DialogTitle>
          <DialogDescription>{gt`Groups organize chats across connected environments. Repositories, accounts and conversation history stay unchanged.`}</DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            const value = name.trim();
            if (!value) return;
            void persistClientSettingsUpdate((current) => ({
              ...current,
              sidebarChatGroups: props.group
                ? current.sidebarChatGroups.map((group) =>
                    group.id === props.group!.id ? { ...group, name: value } : group,
                  )
                : [
                    ...current.sidebarChatGroups,
                    { id: randomUUID(), name: value, threadKeys: [], collapsed: false },
                  ],
            })).then(props.onClose);
          }}
        >
          <DialogPanel>
            <Input
              aria-label={gt`Group name`}
              placeholder={gt`Group name`}
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={props.onClose}>{gt`Cancel`}</Button>
            <Button type="submit" disabled={!name.trim()}>{gt`Save`}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
export function NewChatGroupButton() {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="mx-2 mb-1 flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{gt`Groups`}</span>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          <PlusIcon aria-hidden />
          {gt`New group`}
        </Button>
      </div>
      {open ? <GroupEditor open onClose={() => setOpen(false)} /> : null}
    </>
  );
}
export function ChatGroupHeader(props: {
  group: ChatGroup;
  members: readonly EnvironmentThreadShell[];
  expanded: boolean;
  now: string;
  projects: readonly { ref: ScopedProjectRef; label: string }[];
  onNewThread: (project: ScopedProjectRef) => void;
}) {
  const gt = useGT();
  const labels = useChatStatusLabels();
  const [editing, setEditing] = useState(false);
  const { setNodeRef, isOver } = useDroppable({
    id: `chat-group:${props.group.id}`,
    disabled: props.group.id === PINNED_CHAT_GROUP_ID,
    data: { chatGroupId: props.group.id },
  });
  const pinned = props.group.id === PINNED_CHAT_GROUP_ID;
  const groupPinned = useClientSettings((settings) =>
    settings.sidebarPinnedGroupIds.includes(props.group.id),
  );
  const name = pinned ? gt`Pinned chats` : props.group.id ? props.group.name : gt`Ungrouped`;
  return (
    <li
      ref={setNodeRef}
      className={cn(
        "mt-2 flex list-none items-center rounded-md",
        isOver && "bg-primary/10 ring-1 ring-primary",
      )}
    >
      <button
        type="button"
        data-sidebar-row={`chat-group:${props.group.id}`}
        aria-expanded={props.expanded}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => {
          void persistClientSettingsUpdate((current) => ({
            ...current,
            ...(pinned
              ? { sidebarPinnedCollapsed: !current.sidebarPinnedCollapsed }
              : props.group.id
                ? {
                    sidebarChatGroups: current.sidebarChatGroups.map((group) =>
                      group.id === props.group.id
                        ? { ...group, collapsed: !group.collapsed }
                        : group,
                    ),
                  }
                : { sidebarUngroupedCollapsed: !current.sidebarUngroupedCollapsed }),
          }));
        }}
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0", !props.expanded && "-rotate-90")}
        />
        {pinned || groupPinned ? <PinIcon aria-hidden className="size-3 shrink-0" /> : null}
        <span className="truncate">{name}</span>
        <span className="text-muted-foreground">{props.members.length}</span>
        {!props.expanded
          ? (["attention", "working"] as const).map((status) => {
              const count = props.members.filter(
                (thread) => chatStatus(thread, props.now) === status,
              ).length;
              const Icon = icons[status];
              return count ? (
                <span
                  key={status}
                  aria-label={labels[status]}
                  className="flex items-center gap-1 text-primary"
                >
                  <Icon aria-hidden className="size-3" />
                  {count}
                </span>
              ) : null;
            })
          : null}
      </button>
      {!pinned ? (
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon-sm" aria-label={gt`New chat in group`} />}
          >
            <PlusIcon />
          </MenuTrigger>
          <MenuPopup>
            {props.projects.map((project) => (
              <MenuItem
                key={`${project.ref.environmentId}:${project.ref.projectId}`}
                onClick={() => props.onNewThread(project.ref)}
              >
                {project.label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
      {props.group.id && !pinned ? (
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon-sm" aria-label={gt`Group options`} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup>
            <MenuItem
              onClick={() => {
                void persistClientSettingsUpdate((current) => ({
                  ...current,
                  sidebarPinnedGroupIds: current.sidebarPinnedGroupIds.includes(props.group.id)
                    ? current.sidebarPinnedGroupIds.filter((id) => id !== props.group.id)
                    : [...current.sidebarPinnedGroupIds, props.group.id],
                }));
              }}
            >
              {groupPinned ? <PinOffIcon /> : <PinIcon />}
              {groupPinned ? gt`Unpin group` : gt`Pin group`}
            </MenuItem>
            <MenuItem onClick={() => setEditing(true)}>{gt`Rename group`}</MenuItem>
            <MenuItem
              onClick={() => {
                void persistClientSettingsUpdate((current) => ({
                  ...current,
                  sidebarPinnedGroupIds: current.sidebarPinnedGroupIds.filter(
                    (id) => id !== props.group.id,
                  ),
                  sidebarChatGroups: current.sidebarChatGroups.filter(
                    (group) => group.id !== props.group.id,
                  ),
                }));
              }}
            >{gt`Ungroup chats`}</MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
      {editing ? <GroupEditor group={props.group} open onClose={() => setEditing(false)} /> : null}
    </li>
  );
}
export function ChatStateIndicator(props: { status: ChatStatus }) {
  const labels = useChatStatusLabels();
  const Icon = icons[props.status];
  return (
    <span
      aria-label={labels[props.status]}
      className={cn(
        "inline-flex items-center gap-1 text-2xs text-muted-foreground",
        props.status === "attention" && "text-primary",
        props.status === "working" && "text-info",
      )}
    >
      <Icon aria-hidden className="size-3" />
      {labels[props.status]}
    </span>
  );
}
