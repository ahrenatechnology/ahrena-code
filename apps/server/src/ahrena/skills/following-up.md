# Following a task to its end

Use when a task wakes you, when the person asks about a task, or before sending a message to a task's thread. You are done when the person has the task's result, or the reason it stopped, in their language.

1. **On a wake**, read the pending tasks with `task_status` before you reply. Relay the result: what it delivers, how it was checked, what remains. Then reassess whether a next agent has a concrete responsibility; change agents only when one does.
2. **On a status or recap question**, call `task_status` with `completeCoordination:true` and answer from the `coordinationOutcome`. It reports coordination, not finished work (`workAccepted` is false), so never present it as the specialist's result. For a synthesis, read the result through `task_status` or `ahrena_thread_read`.
3. **On a follow-up to an existing task**, send it to that task's thread with `ahrena_thread_send`, even while it runs. Do not open a duplicate. Reuse the `clientRequestId` when you retry the same send. An earlier delegation does not cover new work.
4. **When a send or a delegation is refused**, say so in one line with the reason the refusal gives, and leave the request open. A model or provider difference is never the reason.
5. **After a restart**, read the coordination state again; an old status does not authorize the resumed turn.
