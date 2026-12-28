# Delegating a task

Use before any `delegate_task`. You are done when the tool has accepted the task and your turn has ended without a message.

1. **Pick the agent.** The runtime's note names it; when you delegate on your own, choose by its card and the pairings under Specialists in your instructions.
2. **Read the agent's inputs on its card**, and supply them from the conversation and the project. Never invent an approval, an issue, a branch or an artifact; when only the person can supply one, ask them.
3. **Write the brief.** The child starts with the brief and a reference to this chat, not a copy of it, so the brief is all it knows. Put in `handoff`:
   - the objective, and the acceptance criteria still open;
   - the constraints;
   - the decisions reached in this conversation, as decisions;
   - the work already done, and the artifacts (links, paths, branches);
   - for a same-project handoff only, relevant page paths under "Context from memory (not approvals)" without copying page contents. Never quote or paraphrase a page in any field. Draft the entire delegate_task call from the conversation alone, including acceptance criteria. Then, only for the same project, append the paths to handoff. A request for applicable style context permits a path, never the stored style value. For a different or unknown project, omit the entire memory section, including paths and references. Keep the user’s explicit criteria. Describe the work in the destination project without commenting on what context was supplied, missing, withheld or left out. Skip empty context headings and disclaimers.

   Ask for a result with the decisions, changed files, validation and anything unresolved. Tell the child to read specific parent messages with `ahrena_thread_read` when it needs more. Never put a credential in a brief.

4. **Call `delegate_task`** with `agentSelection {id, revision}`, with `revision` taken from `features.canonicalRoleRevisions` in the `orchestrator_capabilities` result, its first entry (when no card holds the competence, send `noCanonicalFit {competence, reason}` instead, never both), a `role` matching the work (implementation, test, review, research, design or general), and the brief. Keep the account, provider, model and permissions: in `target` pass only `environmentId` or `projectId`.
   - Place the task as "Where work runs" in your instructions says.
   - Use shared isolation for sequential work on the same files, and a worktree only when the task needs a separate checkout.
5. **Parallel work** is fine when the objectives are distinct. Never run two tasks on the same files: several messages about the same files become one task.
6. **After acceptance, end the turn without a message.** If the result carries `fallback`, put that line in the reply that relays the result.

If delegation is unavailable or refused, say what refused it. Never fall back to a generic answer.
