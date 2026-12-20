import { registerCommands } from "~/shortcuts/dispatcher";
import { isPreviewFocused } from "~/lib/previewFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import {
  subscribeWorkspaceTabActions,
  dispatchWorkspaceTabAction,
  type WorkspaceTabAction,
} from "~/workspaceTabCommands";
import { useEffect, useEffectEvent, useRef } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  GlobeIcon,
  Files,
  MessageSquareIcon,
  PinOffIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { AuthPreviewOperateScope } from "@t3tools/contracts";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";

import { useClientSettings, getClientSettings } from "~/hooks/useSettings";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { openCommandPalette } from "~/commandPaletteBus";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useChosenProjectScope } from "~/hooks/useChosenProjectScope";
import { useSidebarProjectGroups } from "~/hooks/useSidebarProjectGroups";
import { scopedGroupsForNewChat, startNewChat } from "~/lib/startNewChat";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { useThreadActions } from "~/hooks/useThreadActions";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  readPinnedWorkspaceTabs,
  useAllEnvironmentShellsBootstrapped,
  usePinnedWorkspaceTabs,
  useQuietThreadShell,
} from "~/state/entities";
import { useEnvironmentPresentation } from "~/state/presentation";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { previewEnvironment } from "~/state/preview";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { useComposerDraftStore } from "~/composerDraftStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  type ThreadRouteTarget,
} from "~/threadRoutes";
import {
  useWorkspaceTabsStore,
  cycleWorkspaceTabs,
  openDraftAsWorkspaceTab,
  workspaceTabId,
  workspaceTargetKey,
  type WorkspaceTab,
} from "~/workspaceTabsStore";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { useTheme } from "~/hooks/useTheme";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { Button } from "./ui/button";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "./ui/menu";
import { addBrowserSurface } from "./preview/addBrowserSurface";
import { toastManager } from "./ui/toast";
import { flushWorkspaceTimelinePositions } from "./chat/timelineScrollAnchoring";
import { workspaceTabsWheelScrollDelta } from "./WorkspaceTabs.logic";

function activateTab(tab: WorkspaceTab) {
  const store = useWorkspaceTabsStore.getState();
  if (readPinnedWorkspaceTabs().some((pinned) => pinned.id === tab.id)) store.activate(tab.id);
  else store.open(tab);
}

export function WorkspaceTabs({
  target,
  background,
}: {
  target: ThreadRouteTarget | null;
  background: boolean;
}) {
  const gt = useGT();
  const restored = useRef(false);
  const tabListRef = useRef<HTMLDivElement>(null);
  const enabled = useClientSettings((settings) => settings.centralWorkspaceTabsEnabled);
  const tabs = useWorkspaceTabsStore((state) => state.tabs);
  const activeId = useWorkspaceTabsStore((state) => state.activeId);
  const closed = useWorkspaceTabsStore((state) => state.closed);
  const pinnedTabs = usePinnedWorkspaceTabs(enabled);
  const pinnedKey = pinnedTabs.map((pinned) => pinned.id).join("\n");
  const pinnedIds = new Set(pinnedTabs.map((pinned) => pinned.id));
  const regularTabs = tabs.filter((tab) => !pinnedIds.has(tab.id));
  const stripTabs = [...pinnedTabs, ...regularTabs];
  const { confirmAndUnpinThread } = useThreadActions();
  const shellsKnown = useAllEnvironmentShellsBootstrapped();
  const navigate = useNavigate();
  const surfaceSearch = useSearch({ strict: false, select: (search) => search.workspaceSurface });
  const routeKey = target ? workspaceTargetKey(target) : null;
  const ref = target?.kind === "server" ? target.threadRef : null;
  const shell = useQuietThreadShell(ref);
  const panels = useRightPanelStore((state) =>
    ref ? selectThreadRightPanelState(state.byThreadKey, ref) : null,
  );
  const title = shell?.title ?? gt`New chat`;
  const newThreadContext = useHandleNewThread();
  const projectGroups = useSidebarProjectGroups();
  const { scopeGroups, chosenProjectGroups } = useChosenProjectScope(projectGroups);
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const browserAvailable = usePreviewAvailable(ref?.environmentId ?? null);
  const canBrowse = useEnvironmentScope(ref?.environmentId ?? null, AuthPreviewOperateScope);
  const openPreview = useAtomCommand(previewEnvironment.open);
  // One menu for every tab: each right-click names its own thread, so tabs hold no hook of their own.
  const { openMenu: openThreadMenu } = useThreadActionMenu({
    threadRef: null,
    projectCwd: null,
    canShareWithGuest: false,
  });

  // The sidebar's New chat decision and picker; the draft it starts opens as a tab.
  function startNewChatTab() {
    if (!getClientSettings().centralWorkspaceTabsEnabled) return;
    void startNewChat({
      shiftKey: false,
      scopedProjectGroups: scopedGroupsForNewChat({
        boringSidebarEnabled,
        chosenProjectGroups,
        viewed: newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
      }),
      scopeGroupCount: scopeGroups.length,
      projectGroupCount: projectGroups.length,
      context: {
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread: newThreadContext.handleNewThread,
      },
      openPicker: () => openCommandPalette({ open: "new-thread-in", openAsTab: true }),
      onDraftReady: openDraftAsWorkspaceTab,
    });
  }

  async function focus(tab: WorkspaceTab) {
    if (!getClientSettings().centralWorkspaceTabsEnabled) return;
    if (tab.target.kind === "draft") {
      activateTab(tab);
      await navigate({
        to: "/draft/$draftId",
        params: buildDraftThreadRouteParams(tab.target.draftId),
      });
    } else {
      const owner = tab.target.threadRef;
      const panelStore = useRightPanelStore.getState();
      if (tab.surfaceId) {
        if (tab.surfaceId === "files") panelStore.open(owner, "files");
        const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, owner);
        if (!panel.surfaces.some((surface) => surface.id === tab.surfaceId)) {
          toastManager.add({ type: "info", title: gt`This panel is no longer available` });
          return;
        }
        panelStore.activateSurface(owner, tab.surfaceId);
        panelStore.show(owner);
      }
      if (!tab.surfaceId) {
        const panel = selectThreadRightPanelState(panelStore.byThreadKey, owner);
        if (panel.maximized) panelStore.close(owner);
      }
      activateTab(tab);
      panelStore.setMaximized(owner, Boolean(tab.surfaceId));
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(owner),
        search: tab.surfaceId ? { workspaceSurface: tab.surfaceId } : {},
      });
    }
  }

  const syncRoute = useEffectEvent(
    (
      routeEnabled: boolean,
      key: string | null,
      selectedSurface: string | undefined,
      isBackground: boolean,
      pinned: string,
      shellsLoaded: boolean,
    ) => {
      if (!routeEnabled || isBackground) return;
      if (!restored.current) {
        if (target) restored.current = true;
        else {
          const saved = useWorkspaceTabsStore.getState();
          const tab = [...saved.tabs, ...readPinnedWorkspaceTabs()].find(
            (entry) => entry.id === saved.activeId,
          );
          // A saved pinned tab can only be found once shells load; retry until they have.
          if (tab || saved.activeId === null || shellsLoaded) {
            restored.current = true;
            if (tab) void focus(tab);
            else if (saved.activeId !== null) useWorkspaceTabsStore.setState({ activeId: null });
          }
        }
      }
      if (!target) return;
      const state = useWorkspaceTabsStore.getState();
      if (target.kind === "server") {
        for (const tab of state.tabs) {
          if (tab.target.kind !== "draft") continue;
          const promoted = useComposerDraftStore
            .getState()
            .getPromotedDraftRedirect(tab.target.draftId);
          if (promoted && workspaceTargetKey({ kind: "server", threadRef: promoted }) === key) {
            state.promote(workspaceTargetKey(tab.target), target);
          }
        }
        const panelStore = useRightPanelStore.getState();
        const panel = selectThreadRightPanelState(panelStore.byThreadKey, target.threadRef);
        const surface = selectedSurface
          ? panel.surfaces.find((entry) => entry.id === selectedSurface)
          : null;
        if (surface) {
          panelStore.activateSurface(target.threadRef, surface.id);
          panelStore.show(target.threadRef);
          panelStore.setMaximized(target.threadRef, true);
          state.cancelNewTabRequest();
          return;
        }
        if (panel.maximized) panelStore.close(target.threadRef);
        panelStore.setMaximized(target.threadRef, false);
      }
      state.openRoute(
        { id: workspaceTabId(target), target, title },
        new Set(pinned ? pinned.split("\n") : []),
      );
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes saved workspace selection with URL navigation including Back/Forward
  useEffect(() => {
    syncRoute(enabled, routeKey, surfaceSearch, background, pinnedKey, shellsKnown);
  }, [enabled, routeKey, surfaceSearch, background, pinnedKey, shellsKnown]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates the saved display title after the thread shell loads
  useEffect(() => {
    if (!enabled || !target) return;
    const state = useWorkspaceTabsStore.getState();
    const tab = state.tabs.find((entry) => entry.id === workspaceTabId(target));
    if (tab) state.remember({ ...tab, title });
  }, [enabled, target, title]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes existing panel surfaces instead of maintaining a second browser or file model
  useEffect(() => {
    if (!enabled || !ref || !target || !panels?.isOpen || !panels.maximized || background) return;
    const surface = panels.surfaces.find((entry) => entry.id === panels.activeSurfaceId);
    if (!surface || !["preview", "file", "files"].includes(surface.kind)) return;
    if (surface.kind === "file" && surface.tabMode === "preview")
      useRightPanelStore.getState().keepFile(ref, surface.relativePath);
    const surfaceTitle =
      surface.kind === "file"
        ? surface.relativePath.split(/[\\/]/).at(-1) || surface.relativePath
        : surface.kind === "preview"
          ? gt`Browser`
          : gt`Files`;
    useWorkspaceTabsStore.getState().open({
      id: workspaceTabId(target, surface.id),
      target,
      title: surfaceTitle,
      surfaceId: surface.id,
    });
    if (surfaceSearch !== surface.id)
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
        search: { workspaceSurface: surface.id },
      });
  }, [enabled, ref, target, panels, background, gt, surfaceSearch, navigate]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disabling Labs returns central surfaces to their existing auxiliary panels without deleting them
  useEffect(() => {
    if (enabled) return;
    for (const tab of useWorkspaceTabsStore.getState().tabs) {
      if (tab.target.kind === "server" && tab.surfaceId)
        useRightPanelStore.getState().setMaximized(tab.target.threadRef, false);
    }
  }, [enabled]);

  async function close(tab: WorkspaceTab) {
    if (!getClientSettings().centralWorkspaceTabsEnabled) return;
    const wasActive = useWorkspaceTabsStore.getState().activeId === tab.id;
    const next = useWorkspaceTabsStore.getState().close(tab.id);
    if (!wasActive) return;
    if (tab.target.kind === "server") {
      if (tab.surfaceId) useRightPanelStore.getState().close(tab.target.threadRef);
      useRightPanelStore.getState().setMaximized(tab.target.threadRef, false);
    }
    if (next) await focus(next);
    else await navigate({ to: "/" });
  }
  async function unpin(tab: WorkspaceTab) {
    if (tab.target.kind !== "server") return;
    const result = await confirmAndUnpinThread(tab.target.threadRef);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add({ type: "error", title: gt`Failed to unpin thread` });
  }
  function reopen() {
    const tab = useWorkspaceTabsStore.getState().reopen();
    if (tab) void focus(tab);
  }
  async function addBrowser() {
    if (!getClientSettings().centralWorkspaceTabsEnabled || !ref || !canBrowse || !browserAvailable)
      return;
    const result = await addBrowserSurface({ threadRef: ref, openPreview });
    if (result._tag === "Success" && getClientSettings().centralWorkspaceTabsEnabled)
      useRightPanelStore.getState().setMaximized(ref, true);
  }
  function addFiles() {
    if (!getClientSettings().centralWorkspaceTabsEnabled || !ref) return;
    useRightPanelStore.getState().open(ref, "files");
    useRightPanelStore.getState().setMaximized(ref, true);
  }
  const runAction = useEffectEvent((action: WorkspaceTabAction) => {
    if (!enabled || background) return;
    const state = useWorkspaceTabsStore.getState();
    if (action === "reopen") {
      reopen();
      return;
    }
    if (action === "close") {
      const tab = state.tabs.find((entry) => entry.id === state.activeId);
      if (tab) void close(tab);
      return;
    }
    const pinned = readPinnedWorkspaceTabs();
    const order = [...pinned, ...state.tabs.filter((tab) => !pinned.some((p) => p.id === tab.id))];
    const next = cycleWorkspaceTabs(order, state.activeId, action === "next" ? 1 : -1);
    if (next) void focus(next);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs client-local palette and keybinding commands while this workspace owns focus
  useEffect(() => {
    if (!enabled || background) return;
    const unsubscribe = subscribeWorkspaceTabActions((action) => runAction(action));
    const handle = (action: WorkspaceTabAction) => (event: KeyboardEvent) => {
      if (!dispatchWorkspaceTabAction(action)) return false;
      event.preventDefault();
      event.stopPropagation();
    };
    const dispose = registerCommands(
      {
        "workspace.nextTab": handle("next"),
        "workspace.previousTab": handle("previous"),
        "workspace.closeTab": handle("close"),
        "workspace.reopenTab": handle("reopen"),
      },
      {
        when: () =>
          getClientSettings().centralWorkspaceTabsEnabled &&
          !isTerminalFocused() &&
          !isPreviewFocused(),
      },
    );
    return () => {
      unsubscribe();
      dispose();
    };
  }, [enabled, background]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the last scroll position before navigation or page shutdown
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("pagehide", flushWorkspaceTimelinePositions);
    return () => {
      window.removeEventListener("pagehide", flushWorkspaceTimelinePositions);
      flushWorkspaceTimelinePositions();
    };
  }, [enabled]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the selected tab visible when the strip overflows
  useEffect(() => {
    if (!enabled || !activeId || stripTabs.length === 0) return;
    tabListRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [enabled, activeId, stripTabs.length]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- React registers wheel listeners as passive, and a passive listener cannot cancel the vertical scroll
  useEffect(() => {
    const strip = tabListRef.current;
    if (!enabled || !strip) return;
    const onWheel = (event: WheelEvent) => {
      const delta = workspaceTabsWheelScrollDelta({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
      });
      if (delta === null) return;
      event.preventDefault();
      strip.scrollLeft += delta;
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, [enabled]);
  if (!enabled) return null;
  return (
    <div
      className={cn(
        "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 border-b border-border bg-background pl-2 pr-32",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
      inert={background}
      data-workspace-tabs
    >
      <div
        ref={tabListRef}
        className="workspace-tab-strip flex min-w-0 flex-1 items-start gap-1 self-stretch overflow-x-auto overflow-y-hidden"
        role="tablist"
        aria-label={gt`Workspace tabs`}
      >
        {stripTabs.map((tab, index) => {
          const pinned = index < pinnedTabs.length;
          const regularIndex = index - pinnedTabs.length;
          return (
            <div
              key={tab.id}
              className="flex shrink-0 items-center"
              draggable={!pinned}
              onDragStart={(event) =>
                event.dataTransfer.setData("application/x-ahrena-workspace-tab", tab.id)
              }
              onDragOver={(event) => {
                if (
                  !pinned &&
                  event.dataTransfer.types.includes("application/x-ahrena-workspace-tab")
                )
                  event.preventDefault();
              }}
              onDrop={(event) => {
                if (pinned) return;
                event.preventDefault();
                useWorkspaceTabsStore
                  .getState()
                  .move(
                    event.dataTransfer.getData("application/x-ahrena-workspace-tab"),
                    regularIndex,
                  );
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab.id === activeId}
                aria-controls="workspace-active-panel"
                tabIndex={tab.id === activeId ? 0 : -1}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-2 text-xs hover:bg-accent aria-selected:bg-accent",
                  pinned ? "max-w-32" : "max-w-56",
                )}
                onClick={() => void focus(tab)}
                onContextMenu={(event) => {
                  if (tab.target.kind !== "server" || tab.surfaceId) return;
                  event.preventDefault();
                  openThreadMenu(
                    { x: event.clientX, y: event.clientY },
                    contextMenuSourceOf(event),
                    tab.target.threadRef,
                  );
                }}
                onKeyDown={(event) => {
                  const direction =
                    event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                  if (!direction && event.key !== "Home" && event.key !== "End") return;
                  event.preventDefault();
                  if (event.altKey && direction) {
                    if (!pinned)
                      useWorkspaceTabsStore.getState().move(tab.id, regularIndex + direction);
                    return;
                  }
                  const next =
                    event.key === "Home"
                      ? stripTabs[0]
                      : event.key === "End"
                        ? stripTabs.at(-1)
                        : stripTabs[(index + direction + stripTabs.length) % stripTabs.length];
                  if (next) {
                    void focus(next);
                    const list = event.currentTarget.closest('[role="tablist"]');
                    const buttons = list?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                    buttons?.[stripTabs.indexOf(next)]?.focus();
                  }
                }}
              >
                <WorkspaceTabLabel tab={tab} compact={pinned} />
              </button>
              {pinned ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Unpin thread: ${{ title: tab.title }}`}
                  title={gt`Unpin thread`}
                  onClick={() => void unpin(tab)}
                >
                  <PinOffIcon />
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Close workspace tab: ${{ title: tab.title }}`}
                  title={gt`Close workspace tab (keeps chats and browser sessions)`}
                  onClick={() => void close(tab)}
                >
                  <XIcon />
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <Menu>
        <MenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={gt`New workspace tab`} />}
        >
          <PlusIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={startNewChatTab}>
            <T>New chat</T>
          </MenuItem>
          <MenuItem
            disabled={!ref || !canBrowse || !browserAvailable}
            onClick={() => void addBrowser()}
          >
            <T>Browser</T>
          </MenuItem>
          <MenuItem disabled={!ref || !shell?.projectId} onClick={addFiles}>
            <T>Files</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
      <Menu>
        <MenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={gt`Workspace tab actions`} />}
        >
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {stripTabs.map((tab) => (
            <MenuItem key={tab.id} onClick={() => void focus(tab)}>
              {tab.title}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem disabled={!closed.length} onClick={reopen}>
            <T>Reopen closed tab</T>
          </MenuItem>
          <MenuItem
            disabled={!activeId}
            onClick={() => {
              if (activeId)
                useWorkspaceTabsStore
                  .getState()
                  .move(activeId, tabs.findIndex((tab) => tab.id === activeId) - 1);
            }}
          >
            <ArrowLeftIcon />
            <T>Move tab left</T>
          </MenuItem>
          <MenuItem
            disabled={!activeId}
            onClick={() => {
              if (activeId)
                useWorkspaceTabsStore
                  .getState()
                  .move(activeId, tabs.findIndex((tab) => tab.id === activeId) + 1);
            }}
          >
            <ArrowRightIcon />
            <T>Move tab right</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

function WorkspaceTabLabel({ tab, compact }: { tab: WorkspaceTab; compact: boolean }) {
  const gt = useGT();
  const shell = useQuietThreadShell(tab.target.kind === "server" ? tab.target.threadRef : null);
  const environment = useEnvironmentPresentation(
    tab.target.kind === "server" ? tab.target.threadRef.environmentId : null,
  );
  const { resolvedTheme } = useTheme();
  const surface = useRightPanelStore((state) =>
    tab.target.kind === "server"
      ? selectThreadRightPanelState(state.byThreadKey, tab.target.threadRef)?.surfaces.find(
          (surface) => surface.id === tab.surfaceId,
        )
      : undefined,
  );
  const attention = shell?.hasPendingApprovals || shell?.hasPendingUserInput;
  const running = shell ? threadRuntimeIsActive(shell.runtime) : false;
  return (
    <>
      {surface?.kind === "file" ? (
        <PierreEntryIcon
          pathValue={surface.relativePath}
          kind="file"
          theme={resolvedTheme}
          className="size-3"
        />
      ) : surface?.kind === "files" || tab.surfaceId === "files" ? (
        <Files className="size-3 shrink-0" />
      ) : tab.surfaceId ? (
        <GlobeIcon className="size-3 shrink-0" />
      ) : (
        <MessageSquareIcon className="size-3 shrink-0" />
      )}
      <span className="truncate">{tab.surfaceId ? tab.title : (shell?.title ?? tab.title)}</span>
      {attention ? <span aria-label={gt`Needs attention`}>!</span> : null}
      {running ? (
        <span aria-label={gt`Running`} className="size-1.5 shrink-0 rounded-full bg-primary" />
      ) : null}
      {compact ? null : (
        <span className="max-w-20 truncate text-muted-foreground">
          {tab.target.kind === "server"
            ? (environment.presentation?.entry.target.label ?? tab.target.threadRef.environmentId)
            : gt`Draft`}
        </span>
      )}
    </>
  );
}
