import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react";

import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { desktopUpdateStateAtom } from "../state/desktopUpdate";
import { resolveDesktopUpdatePromptVersion } from "./desktopUpdate.logic";
import { downloadLocalUpdate } from "./sidebar/SidebarUpdatePill";
import { getUpdateEverythingRun } from "./sidebar/updateEverythingRun";
import { toastManager } from "./ui/toast";

const DISMISSED_VERSION_KEY = "t3code:desktop-update-prompt:dismissed-version";

let promptedVersion: string | null = null;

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
  return appAtomRegistry.subscribe(desktopUpdateStateAtom, offerAvailableUpdate, {
    immediate: true,
  });
}
