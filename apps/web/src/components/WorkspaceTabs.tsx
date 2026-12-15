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
  PlusIcon,
  XIcon,
} from "lucide-react";
import { AuthPreviewOperateScope } from "@t3tools/contracts";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";

import { useClientSettings, getClientSettings } from "~/hooks/useSettings";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { useQuietThreadShell } from "~/state/entities";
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
  workspaceTabId,
  workspaceTargetKey,
  type WorkspaceTab,
} from "~/workspaceTabsStore";
import { useTheme } from "~/hooks/useTheme";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { Button } from "./ui/button";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "./ui/menu";
import { addBrowserSurface } from "./preview/addBrowserSurface";
import { toastManager } from "./ui/toast";
import { flushWorkspaceTimelinePositions } from "./chat/timelineScrollAnchoring";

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
  const navigate = useNavigate();
  const surfaceSearch = useSearch({ strict: false, select: (search) => search.workspaceSurface });
  const routeKey = target ? workspaceTargetKey(target) : null;
  const ref = target?.kind === "server" ? target.threadRef : null;
  const shell = useQuietThreadShell(ref);
  const panels = useRightPanelStore((state) =>
    ref ? selectThreadRightPanelState(state.byThreadKey, ref) : null,
  );
  const title = shell?.title ?? gt`New chat`;
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const browserAvailable = usePreviewAvailable(ref?.environmentId ?? null);
  const canBrowse = useEnvironmentScope(ref?.environmentId ?? null, AuthPreviewOperateScope);
  const openPreview = useAtomCommand(previewEnvironment.open);
  // One menu for every tab: each right-click names its own thread, so tabs hold no hook of their own.
  const { openMenu: openThreadMenu } = useThreadActionMenu({
    threadRef: null,
    projectCwd: null,
    canShareWithGuest: false,
  });

  async function focus(tab: WorkspaceTab) {
    if (!getClientSettings().centralWorkspaceTabsEnabled) return;
    if (tab.target.kind === "draft") {
      useWorkspaceTabsStore.getState().open(tab);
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
      useWorkspaceTabsStore.getState().open(tab);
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
    ) => {
      if (!routeEnabled || isBackground) return;
      if (!restored.current) {
        restored.current = true;
        if (!target) {
          const saved = useWorkspaceTabsStore.getState();
          const tab = saved.tabs.find((entry) => entry.id === saved.activeId);
          if (tab) void focus(tab);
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
          return;
        }
        if (panel.maximized) panelStore.close(target.threadRef);
        panelStore.setMaximized(target.threadRef, false);
      }
      state.open({ id: workspaceTabId(target), target, title });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes saved workspace selection with URL navigation including Back/Forward
  useEffect(() => {
    syncRoute(enabled, routeKey, surfaceSearch, background);
  }, [enabled, routeKey, surfaceSearch, background]);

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
    const index = state.tabs.findIndex((tab) => tab.id === state.activeId);
    if (action === "reopen") {
      reopen();
      return;
    }
    if (action === "close") {
      const tab = state.tabs[index];
      if (tab) void close(tab);
      return;
    }
    const next =
      state.tabs[(index + (action === "next" ? 1 : -1) + state.tabs.length) % state.tabs.length];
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
    if (!enabled || !activeId || tabs.length === 0) return;
    tabListRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [enabled, activeId, tabs.length]);
  if (!enabled) return null;
  return (
    <div
      className="flex min-h-10 shrink-0 items-center gap-1 border-b border-border bg-background pl-2 pr-32"
      inert={background}
      data-workspace-tabs
    >
      <div
        ref={tabListRef}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:h-1"
        role="tablist"
        aria-label={gt`Workspace tabs`}
      >
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            className="flex shrink-0 items-center"
            draggable
            onDragStart={(event) =>
              event.dataTransfer.setData("application/x-ahrena-workspace-tab", tab.id)
            }
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("application/x-ahrena-workspace-tab"))
                event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              useWorkspaceTabsStore
                .getState()
                .move(event.dataTransfer.getData("application/x-ahrena-workspace-tab"), index);
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab.id === activeId}
              aria-controls="workspace-active-panel"
              tabIndex={tab.id === activeId ? 0 : -1}
              className="flex max-w-56 items-center gap-2 rounded-md px-2 py-2 text-xs hover:bg-accent aria-selected:bg-accent"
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
                  useWorkspaceTabsStore.getState().move(tab.id, index + direction);
                  return;
                }
                const next =
                  event.key === "Home"
                    ? tabs[0]
                    : event.key === "End"
                      ? tabs.at(-1)
                      : tabs[(index + direction + tabs.length) % tabs.length];
                if (next) {
                  void focus(next);
                  const list = event.currentTarget.closest('[role="tablist"]');
                  const buttons = list?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                  buttons?.[tabs.indexOf(next)]?.focus();
                }
              }}
            >
              <WorkspaceTabLabel tab={tab} />
            </button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Close workspace tab: ${{ title: tab.title }}`}
              title={gt`Close workspace tab (keeps chats and browser sessions)`}
              onClick={() => void close(tab)}
            >
              <XIcon />
            </Button>
          </div>
        ))}
      </div>
      <Menu>
        <MenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={gt`New workspace tab`} />}
        >
          <PlusIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            disabled={!defaultProjectRef}
            onClick={() => {
              if (getClientSettings().centralWorkspaceTabsEnabled && defaultProjectRef)
                void handleNewThread(defaultProjectRef);
            }}
          >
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
          {tabs.map((tab) => (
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

function WorkspaceTabLabel({ tab }: { tab: WorkspaceTab }) {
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
      <span className="max-w-20 truncate text-muted-foreground">
        {tab.target.kind === "server"
          ? (environment.presentation?.entry.target.label ?? tab.target.threadRef.environmentId)
          : gt`Draft`}
      </span>
    </>
  );
}
