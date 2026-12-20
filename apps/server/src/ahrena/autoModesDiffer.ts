// The coordination text the runtime hands Auto when a continue is not applied because the specialist's
// model or permission modes differ from the thread's. Shared by the Orchestrator and the Auto eval.

export const AUTO_COORDINATION_MODES_DIFFER_INSTRUCTION =
  "You may only report this task's status from what you already have. You must not run commands, change files, or send messages or comments yourself, and you must not send this request to this task's specialist with ahrena_thread_send: its model or permission modes differ from this thread's. If the request asks for any action, use delegate_task to start new work under the current modes, or tell the person why the specialist was not continued.";

export const AUTO_COORDINATION_MODES_DIFFER_TOPICS_INSTRUCTION =
  "For the topic on the block's first line you may only report this task's status from what you already have; you must not run commands, change files, or send messages or comments yourself, and you must not send that topic to this task's specialist with ahrena_thread_send: its model or permission modes differ from this thread's. If that topic asks for any action, use delegate_task to start new work under the current modes, or tell the person why the specialist was not continued. This limit does not apply to the remaining topics: route each of them as the block says.";

export const AUTO_COORDINATION_MODES_DIFFER_BLOCKER =
  "The specialist was not continued: its model or permission modes differ from this thread's, and a follow-up never changes them. No follow-up was sent. New work under the current modes needs a new delegation.";
