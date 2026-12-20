import { AUTO_USER_FILES_INSTRUCTION, type AutoUserFilesOffer } from "./autoOutcome.ts";

// The coordination text the runtime hands Auto when a continue is not applied because the specialist's
// model or permission modes differ from the thread's. Shared by the Orchestrator and the Auto eval.

export interface AutoModesDifferTexts {
  readonly instruction: string;
  readonly topicsInstruction: string;
}

// `userFiles` adds the user-files allowance, as for the other restricted texts; without it the turn may
// only report this task's status and may not change any file.
export function autoModesDifferInstructions({
  userFiles,
}: AutoUserFilesOffer): AutoModesDifferTexts {
  const report = userFiles
    ? "report this task's status from what you already have, and produce files for the user as allowed below"
    : "only report this task's status from what you already have";
  const changeFiles = userFiles
    ? "change files other than the files for the user allowed below"
    : "change files";
  const allowance = userFiles ? ` ${AUTO_USER_FILES_INSTRUCTION}` : "";
  return {
    instruction: `You may ${report}. You must not run commands, ${changeFiles}, or send messages or comments yourself, and you must not send this request to this task's specialist with ahrena_thread_send: its model or permission modes differ from this thread's. If the request asks for any action, use delegate_task to start new work under the current modes, or tell the person why the specialist was not continued.${allowance}`,
    topicsInstruction: `For the topic on the block's first line you may ${report}; you must not run commands, ${changeFiles}, or send messages or comments yourself, and you must not send that topic to this task's specialist with ahrena_thread_send: its model or permission modes differ from this thread's. If that topic asks for any action, use delegate_task to start new work under the current modes, or tell the person why the specialist was not continued. This limit does not apply to the remaining topics: route each of them as the block says.${allowance}`,
  };
}

const AUTO_USER_FILES_MODES_DIFFER = autoModesDifferInstructions({ userFiles: true });

export const AUTO_COORDINATION_MODES_DIFFER_INSTRUCTION = AUTO_USER_FILES_MODES_DIFFER.instruction;

export const AUTO_COORDINATION_MODES_DIFFER_TOPICS_INSTRUCTION =
  AUTO_USER_FILES_MODES_DIFFER.topicsInstruction;

export const AUTO_COORDINATION_MODES_DIFFER_BLOCKER =
  "The specialist was not continued: its model or permission modes differ from this thread's, and a follow-up never changes them. No follow-up was sent. New work under the current modes needs a new delegation.";
