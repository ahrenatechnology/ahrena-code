# Ahrena agents

Open **Agents** beside the model picker in the chat composer. The button also shows the current agent. Search or filter the shelf, inspect a role, then choose **Use in this chat**. Finish or stop an active turn before changing roles.

The role and the provider are separate selections. Choosing an agent preserves the chat, files, model, account and permission mode. The selected role is stored on the server with the chat. Changing the provider between Claude and Codex keeps that selection; the provider's existing context-handoff behavior still applies.

New web and desktop drafts start with **Ahrena Auto** on supported providers when the connected server supports Auto. Servers with the universal runtime bind canonical roles independently of the chosen provider or model. Older servers retain Athena as their default. **Make project default** changes the default for future drafts on that project's server. Existing chats retain their original behavior until explicitly changed. **T3 · compatibility** restores the original provider instructions and native agents. Older servers without universal role support still require compatibility mode outside Claude and Codex.

The shelf uses a versioned Ahrena Framework snapshot. A manually selected agent's canonical instructions run in the main session; referenced skills and documents are read on demand from the app's private snapshot. This is a role binding over the existing Ahrena adapters, not a global plugin installation. It does not change logins, grant additional tool permissions, force the framework's model hint, or automatically run installation hooks. Delegation continues through the tools available to the selected provider.

The same chat selection can be read or changed through `ahrena_thread_configure` using `agentSelection`. Make role and model changes separately, between turns, only on the user's request.

## Ahrena Auto

Auto coordinates the main chat and starts each request in the chat. It answers lookups, short writing, operational actions and small work itself, and asks a clarifying question in the chat when a request is ambiguous; it does not open an intake task with Themis. When a delegation trigger appears (a repository change, a specialist's gate, a full product plan, architecture, or long-running or parallel work), it chooses a canonical specialist for that responsibility and delegates through the existing task runtime. When no specialist covers substantial work, such as a research report across many sources, or when you ask for a separate agent, it can start an ad hoc agent instead, which is a plain agent and is never presented as a specialist. A short approval or an answer continues the one task that is waiting on it. Implementation goes to a domain coordinator (Iris, Apollo or Clio); an executor only receives work when its execution brief exists. Coordination questions about an accepted task use its verified status rather than starting another specialist. The coordinator receives the specialist result and decides the next handoff. Each task carries the objective, constraints, decisions and remaining work, plus a reference to the parent conversation; it does not receive a full transcript automatically. The main chat keeps the conversation and shows each accepted specialist selection, delegation card and result. Follow-ups can continue the accepted specialist through the existing child chat, and status checks or result synthesis record which task the coordinator consulted. A status read alone does not complete a turn: the coordinator must return a verified coordination or blocked outcome, which never counts as accepted specialist work. A blocked work request stays pending. After a restart, coordination must be verified again. Accepted work receipts belong to their turn and survive restarts; an earlier delegation alone does not cover new work. If a turn ends without a handoff or a task interaction, the runtime attempts one corrective turn. It preserves Stop, declined approvals and newer requests, and does not silently accept a generic response. Native maintenance commands such as `/compact` are not work requests.

The composer shows **Auto · Athena**, for example, with the active specialist's portrait. This reflects the last accepted delegation, persists across reconnects and changes with the next handoff. It does not imply that a completed specialist is still running; use the task card for execution status. Before the first handoff, the selector shows **Ahrena Auto**. Click the same control to open the shelf and switch to a manual agent or Ahrena compatibility between turns.

Auto uses the current local server, provider instance and model. Independent tasks can run in parallel under the same coordinator and chat. Related follow-ups stay with their specialist, and retries of the same operation reuse their request identity instead of creating another child. The existing budget of eight handoffs per user request remains; completion wakes do not reset it. A refusal reports the blocker and never counts as acceptance. It respects the existing permission, approval and stop behavior. Remote web clients can use Auto on an updated host, but Auto does not delegate across different environments. The mobile clients preserve the shared state; the agent shelf is currently available on web and desktop.

### Project memory in Auto

Open **Settings → Memory** on web or desktop and select the environment. **Settings → Integrations** opens the same controls. The setting applies to all clients of that server. A note goes to global memory, which every project reads, unless you say it is for this project. Project notes, including those saved before global memory existed, stay in their project.

- **Protected** is the default. Notes are read only with providers whose tool calls Ahrena can block before execution, such as Claude. With other providers, such as Codex, a manual agent can still save an explicit correction, decision or piece of feedback, but nothing is read back. Auto does not answer directly with those providers, so it saves nothing from them either.
- **Shared** lets any selected provider receive project memory, even when Ahrena cannot block tool calls in advance. A correction saved from a Claude chat reaches a Codex chat with a manual agent such as Apollo, and the other way around. External tools may receive it too. Select **Save** and confirm **Share memory** to allow this. Cancel to keep the current setting.
- **Disabled** blocks new reads and writes and keeps saved notes. **Turn back on** restores Protected access.

Changes affect future access only. Switching back cannot recall information already sent. Changing access restarts the service, so memory may briefly be unavailable. Check the reported status before trying again after an interruption. Older servers only support turning memory off and back on.

If Auto cannot read project memory, it is instructed to let you know briefly and continue with the conversation. That notice says nothing about whether a note was saved. A search that finds no matching notes produces no warning.

A message that starts with `Correction:`, `Decision:` or `Feedback:` and states the fact plainly, without a question, or that asks to remember something ("Remember that …"), becomes a suggested note. It waits in **Memory → Review** until you accept it.

To use notes you already keep in Claude Code, open **Memory → Review → Import knowledge** and pick the Claude Code memory to bind. Revoking a binding stops new imports; notes already imported stay saved and keep being read.

### Auto persona

The server setting `autoPersona` chooses how Auto talks and which specialist new work enters through when the routing is otherwise a tie:

- `neutral` (the default) is Auto as described above. A server that never set the persona behaves exactly as before.
- `product` makes Auto speak as a Product Manager in Themis's voice: it frames questions and results in value, scope, success criterion and acceptance, and new substantive work that could go to Themis or Athena goes to Themis.
- `delivery` makes Auto speak as a Tech Lead in Athena's voice: it frames questions and results in plan, risks, pull requests and merge, and new substantive work that could go to Themis or Athena goes to Athena only when the request states the deliverable and at least one explicit bound on it (a size, a format, a limit, a deadline, or a named endpoint or screen); a request that names only a topic or a goal goes to Themis.
- `custom` is accepted and behaves as `neutral` for now.

When Auto splits such a request into topics, the topic the preferred specialist owns comes first and the routing names that specialist.

A persona never changes what Auto may do. Small requests are still answered in the chat, substantive work is still delegated, permissions and the handoff limit stay as they are, and Auto never impersonates a specialist: in `product` mode it still delegates a full product plan to Themis.

The persona applies to the whole server, not to a single chat or project. With Claude, Auto's voice changes in a new or reopened thread, because the instructions are fixed when the thread's session starts; routing follows the setting from the next request.
