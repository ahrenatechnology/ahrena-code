# Central workspace tabs

Turn on **Settings → Labs → Central workspace tabs** in the web or desktop app. This preference belongs to the current device. Native mobile clients keep their existing navigation.

Opening a chat replaces the current chat tab, unless that tab is pinned or shows a browser or files panel; then the chat opens in a new tab. To open a chat in a new tab on purpose, middle-click it in the sidebar, choose **Open in new tab** from its menu, or use **+ → New chat**. Use **+** to also open the current chat's browser or its files.

Pinned chats sit at the left of the tab bar, with an unpin button instead of a close button. While the tab bar is on, the sidebar hides its Pinned section. Unpinning a chat returns it to the sidebar. Opening a file from the central explorer keeps it as a document tab. Tabs show their environment, so chats on different machines stay distinct.

Closing a central tab only removes it from this workspace. It does not delete the chat, discard its draft, stop a task, or close the underlying browser session. Use **Reopen closed tab** from the tab menu or command palette to return. The panel’s original tab strip remains below the workspace tabs, with its context menus, file actions, browser audio and session controls. Closing a tab in that panel still closes the underlying tool or browser session. Browser sessions use the existing permissions; availability depends on the connected environment and platform. A browser session that has ended cannot be recovered by reopening its workspace tab.

Drag tabs to reorder them. With a tab focused, use Left/Right or Home/End to select a tab, and Alt+Left/Right to reorder it. **Next workspace tab** and **Previous workspace tab** default to Mod+Alt+Right/Left outside terminals and browser content. Closing and reopening tabs can be assigned shortcuts in **Settings → Keybindings**.

The workspace restores its tab order on this device. Chat drafts and scroll positions are retained without keeping every conversation mounted. Back and Forward follow chat and central-panel navigation. If a remote environment is disconnected, its chat remains subject to the normal connection and access checks.

Turning the Labs option off returns to ordinary navigation. Saved tabs, drafts and running tasks remain intact. Workspace-tab commands are inactive until the option is enabled again. These are client navigation commands; server MCP tools continue to operate on chats and browser sessions through their existing permissions, without selecting an arbitrary device's active tab.
