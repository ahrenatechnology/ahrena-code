# Organize chats in Ahrena Code

Use **New group** in the sidebar to collect conversations from different projects or connected environments. Drag a chat onto a group header, or choose **Move to group** in its existing menu. A chat belongs to one group; its repository, account, agent, history and execution state stay unchanged.

The status tabs filter chats inside their groups. An approval or input request takes priority over a snooze. Snoozed chats show their return time, and retain their wake action. Settled chats retain their reopen action. Older settled chats load in pages through **Show more**, rather than loading the whole history at startup.

Use the sort button beside **More** to choose **By group** or **Most recent**. **Most recent** shows every chat in one list by last update, with pinned chats first and each chat's group on its card. Sorting never moves a chat to another group. To change a chat's group, use **Move to group** or switch back to **By group**. The choice is saved on this device.

The card shows the coordinating agent's portrait and name. Auto shows the active specialist when the server has recorded a delegation; otherwise it shows Ahrena Auto. Legacy sessions retain the Ahrena label.

Use a group's plus button to choose a project for a new chat. Rename a group through its menu. **Ungroup chats** removes the group, returning its chats to **Ungrouped** without deleting conversations.

Pinned chats appear in a special group above the other groups. Pinning preserves the original group; unpinning returns the chat there. The status tabs also apply to pinned chats. Use **Pin group** in a group menu to keep it above ordinary groups, below pinned chats. You can pin several groups; they keep their relative order. **Unpin group** restores its normal position. Pinning and collapsing groups are preferences on this device and apply across its local and remote environments.

Groups synchronize with compatible connected environments, including Workstation. Your existing groups are imported automatically, without moving or copying conversations. Offline edits merge when the app reconnects. When the same chat is moved differently on two disconnected devices, one assignment wins consistently; different chats' edits are preserved. A removed group is not restored by an older offline snapshot.

Agents can use `ahrena_groups_list` and `ahrena_groups_update` through the internal MCP. Listing returns chat ids for the agent's current environment. Moving a chat changes only its group. Group names and removal synchronize between connected environments; removing a group never deletes its conversations. Writes require a full-access calling agent. Changes made while clients are disconnected remain stored on that server until a compatible client reconnects and synchronizes them. Older servers retain the existing sidebar behavior until updated.

Turning off **Chat groups and status tabs** in Settings → Labs restores the original sidebar while retaining your groups.
