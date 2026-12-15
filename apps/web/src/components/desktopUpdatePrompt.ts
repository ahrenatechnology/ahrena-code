import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react";

import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { desktopUpdateStateAtom } from "../state/desktopUpdate";
import { resolveDesktopUpdatePromptVersion } from "./desktopUpdate.logic";
import { downloadLocalUpdate } from "./sidebar/SidebarUpdatePill";
import {
  getUpdateEverythingRun,
  subscribeUpdateEverythingRun,
} from "./sidebar/updateEverythingRun";
import { toastManager } from "./ui/toast";

const DISMISSED_VERSION_KEY = "t3code:desktop-update-prompt:dismissed-version";

let promptedVersion: string | null = null;
let activeToastId: string | null = null;

function readDismissedVersion(): string | null {
  try {
    return getLocalStorageItem(DISMISSED_VERSION_KEY, Schema.String);
  } catch {
    return null;
  }
}

function dismissVersion(version: string): void {
  try {
    setLocalStorageItem(DISMISSED_VERSION_KEY, version, Schema.String);
  } catch {
    // Without storage the prompt returns on the next launch; the sidebar icon still works.
  }
}

function showPrompt(version: string): void {
  const bridge = window.desktopBridge;
  if (!bridge) return;
  promptedVersion = version;
  const close = () => toastManager.close(id);
  const id = toastManager.add({
    type: "info",
    title: m(msg`Ahrena Code ${{ version }} is available`),
    timeout: 0,
    onClose: () => {
      if (activeToastId === id) activeToastId = null;
    },
    actionProps: {
      children: m(msg("Download and install")),
      onClick: () => {
        close();
        void downloadLocalUpdate(bridge, { notifyDownloaded: true });
      },
    },
    data: {
      actionLayout: "stacked-end",
      secondaryActionProps: {
        children: m(msg("Later")),
        onClick: () => {
          dismissVersion(version);
          close();
        },
      },
      secondaryActionVariant: "ghost",
    },
  });
  activeToastId = id;
}

function offerAvailableUpdate(): void {
  const version = resolveDesktopUpdatePromptVersion({
    state: AsyncResult.getOrElse(appAtomRegistry.get(desktopUpdateStateAtom), () => null),
    dismissedVersion: readDismissedVersion(),
    promptedVersion,
    isUpdateEverythingRunning: getUpdateEverythingRun() !== null,
  });
  if (version !== null) showPrompt(version);
}

/** Offers a newly found desktop release in a toast. Inert without the desktop bridge. */
export function startDesktopUpdatePrompt(): () => void {
  if (!window.desktopBridge) return () => {};
  const unsubscribeState = appAtomRegistry.subscribe(desktopUpdateStateAtom, offerAvailableUpdate, {
    immediate: true,
  });
  // A run that starts while the prompt is open takes over the update flow.
  const unsubscribeRun = subscribeUpdateEverythingRun(() => {
    if (activeToastId === null || getUpdateEverythingRun() === null) return;
    toastManager.close(activeToastId);
    activeToastId = null;
  });
  return () => {
    unsubscribeState();
    unsubscribeRun();
  };
}
