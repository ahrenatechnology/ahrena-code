import type { ScopedProjectRef } from "@t3tools/contracts";
import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { useGT } from "gt-react";
import {
  AlarmClockIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotIcon,
  EllipsisIcon,
  FolderIcon,
  PlusIcon,
  PinIcon,
} from "lucide-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { persistClientSettingsUpdate } from "../../hooks/useSettings";
import {
  chatStatus,
  PINNED_CHAT_GROUP_ID,
  type ChatGroup,
  type ChatStatus,
  type ChatStatusFilter,
} from "../../sidebarChatGroups";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Dialog, DialogPopup, DialogTitle, DialogDescription, DialogFooter } from "../ui/dialog";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { cn, randomUUID } from "../../lib/utils";

const icons = {
  all: FolderIcon,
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
    all: gt`All`,
    attention: gt`Needs you`,
    working: gt`Working`,
    snoozed: gt`Snoozed`,
    settled: gt`Settled`,
    idle: gt`Idle`,
    problem: gt`Issues`,
  };
}
export function ChatStatusTabs(props: {
  value: ChatStatusFilter;
  onChange: (value: ChatStatusFilter) => void;
  threads: readonly EnvironmentThreadShell[];
  settledCount: number;
  now: string;
}) {
  const gt = useGT();
  const labels = useChatStatusLabels();
  const keys = Object.keys(labels) as ChatStatusFilter[];
  return (
    <div
      role="tablist"
      aria-label={gt`Thread status`}
      className="mx-2 mb-3 flex overflow-x-auto border-b border-sidebar-border [&::-webkit-scrollbar]:h-1"
    >
      {keys.map((key, index) => {
        const Icon = icons[key];
        const loadedCount = props.threads.filter(
          (thread) => key === "all" || chatStatus(thread, props.now) === key,
        ).length;
        const loadedSettled = props.threads.filter(
          (thread) => thread.settledOverride === "settled",
        ).length;
        const count =
          loadedCount +
          (key === "all" || key === "settled"
            ? Math.max(0, props.settledCount - loadedSettled)
            : 0);
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={props.value === key}
            tabIndex={props.value === key ? 0 : -1}
            onClick={() => props.onChange(key)}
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
              props.onChange(keys[next]!);
              const target =
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  '[role="tab"]',
                )[next];
              target?.focus();
            }}
            className={cn(
              "flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2.5 py-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              props.value === key && "border-primary text-foreground",
            )}
          >
            <Icon aria-hidden className="size-3" />
            <span>{labels[key]}</span>
            <span className="text-2xs tabular-nums text-muted-foreground">{count}</span>
          </button>
        );
      })}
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
      <DialogPopup>
        <DialogTitle>{props.group ? gt`Rename group` : gt`New group`}</DialogTitle>
        <DialogDescription>{gt`Groups organize chats across connected environments. Repositories, accounts and conversation history stay unchanged.`}</DialogDescription>
        <form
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
          <div className="my-4">
            <Input
              aria-label={gt`Group name`}
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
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
        {pinned ? <PinIcon aria-hidden className="size-3 shrink-0" /> : null}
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
            <MenuItem onClick={() => setEditing(true)}>{gt`Rename group`}</MenuItem>
            <MenuItem
              onClick={() => {
                void persistClientSettingsUpdate((current) => ({
                  ...current,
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
