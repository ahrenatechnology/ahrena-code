# Ahrena agents

Open **Agents** beside the model picker in the chat composer. The button also shows the current agent. Search or filter the shelf, inspect a role, then choose **Use in this chat**. Finish or stop an active turn before changing roles.

The role and the provider are separate selections. Choosing an agent preserves the chat, files, model, account and permission mode. The selected role is stored on the server with the chat. Changing the provider between Claude and Codex keeps that selection; the provider's existing context-handoff behavior still applies.

New web and desktop drafts start with **Ahrena Auto** on supported providers when the connected server supports Auto. Servers with the universal runtime bind canonical roles independently of the chosen provider or model. Older servers retain Athena as their default. **Make project default** changes the default for future drafts on that project's server. Existing chats retain their original behavior until explicitly changed. **T3 · compatibility** restores the original provider instructions and native agents. Older servers without universal role support still require compatibility mode outside Claude and Codex.

The shelf uses a versioned Ahrena Framework snapshot. A manually selected agent's canonical instructions run in the main session; referenced skills and documents are read on demand from the app's private snapshot. This is a role binding over the existing Ahrena adapters, not a global plugin installation. It does not change logins, grant additional tool permissions, force the framework's model hint, or automatically run installation hooks. Delegation continues through the tools available to the selected provider.

The same chat selection can be read or changed through `ahrena_thread_configure` using `agentSelection`. Make role and model changes separately, between turns, only on the user's request.

## Ahrena Auto

Auto coordinates the main chat and chooses a canonical specialist for each concrete responsibility. Every user request is delegated through the existing task runtime, including intake and small analyses. The coordinator receives the specialist result and decides the next handoff. It does not perform generic specialist work itself. Each task carries the objective, constraints, decisions and remaining work, plus a reference to the parent conversation; it does not receive a full transcript automatically. The main chat keeps the conversation and shows each accepted specialist selection, delegation card and result. The shared execution layer rejects a completed Auto turn without an accepted handoff; it does not silently fall back to a generic response. Native maintenance commands such as `/compact` are not work requests.

The composer shows **Auto · Athena**, for example, with the active specialist's portrait. This reflects the last accepted delegation, persists across reconnects and changes with the next handoff. It does not imply that a completed specialist is still running; use the task card for execution status. Before the first handoff, the selector shows **Ahrena Auto**. Click the same control to open the shelf and switch to a manual agent or Ahrena compatibility between turns.

Auto uses the current local server, provider instance and model. It allows one running delegation and at most eight handoffs per user request; completion wakes do not reset that budget. It respects the existing permission, approval and stop behavior. Remote web clients can use Auto on an updated host, but Auto does not delegate across different environments. The mobile clients preserve the shared state; the agent shelf is currently available on web and desktop.
