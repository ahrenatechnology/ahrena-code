import * as NodeUtil from "node:util";

import { OrchestratorMcpFailure, type TerminalSummary } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as TerminalManager from "../../../terminal/Manager.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TERMINAL_READ_DEFAULT_LINES, TerminalToolkit } from "./tools.ts";

// The most one call returns, shared by the terminals it reads.
const MAX_TERMINALS = 8;
const MAX_OUTPUT_CHARS = 32_000;
// Enough raw history for that much text once control sequences are removed.
const MAX_HISTORY_BYTES = 256 * 1024;

// String sequences (window title, device control and the like) carry a payload, which goes with them.
// An unterminated one ends at its line.
const STRING_SEQUENCE = /\u001b[\]P_^X][^\u0007\u001b\n]*(?:\u0007|\u001b\\)?/gu;
// Every other control character but newline, tab and the carriage return handled per line.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;

// What a carriage return leaves on screen: the text written after the last one.
const overwritten = (line: string): string => {
  const kept = line.replace(/\r+$/u, "");
  return kept.slice(kept.lastIndexOf("\r") + 1);
};

/** Raw terminal history as the last `lines` lines of plain text, at most `chars` long. */
function terminalText(
  history: string,
  { lines, chars }: { readonly lines: number; readonly chars: number },
): { readonly output: string; readonly truncated: boolean } {
  const all = NodeUtil.stripVTControlCharacters(history.replace(STRING_SEQUENCE, ""))
    .replace(CONTROL, "")
    .split("\n")
    .map(overwritten);
  while (all.at(-1) === "") all.pop();
  const text = all.slice(-lines).join("\n");
  return { output: text.slice(-chars), truncated: all.length > lines || text.length > chars };
}

// The history a viewer is handed on attach. The subscription ends at once: nothing is typed or resized.
const history = Effect.fn("terminalRead.history")(function* (terminal: TerminalSummary) {
  const terminals = yield* TerminalManager.TerminalManager;
  let text = "";
  let stop: () => void = () => {};
  yield* terminals
    .observeStream(
      {
        threadId: terminal.threadId,
        terminalId: terminal.terminalId,
        maxHistoryBytes: MAX_HISTORY_BYTES,
      },
      (event) =>
        Effect.sync(() => {
          if (event.type === "snapshot") text = event.snapshot.history;
        }),
      (cleanup) => {
        stop = cleanup;
      },
    )
    .pipe(Effect.ensuring(Effect.sync(() => stop())));
  return text;
});

// The caller gets a generic failure; the log names the terminal and the error's tag, never its text.
const readFailed = Effect.fn("terminalRead.failed")(function* (
  { threadId, terminalId }: TerminalSummary,
  code: string,
) {
  const random = yield* SecureRandom.SecureRandom;
  const correlationId = yield* random.uuidV4().pipe(Effect.orElseSucceed(() => "unavailable"));
  yield* Effect.logWarning("Reading a terminal failed", {
    operation: "ahrena_terminal_read",
    code,
    threadId,
    terminalId,
    correlationId,
  });
  return yield* new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: `The terminal could not be read. Correlation id: ${correlationId}.`,
  });
});

const handlers = {
  ahrena_terminal_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId;
      if (threadId === undefined || (input.threadId ?? threadId) !== threadId)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only this thread's own terminal can be read.",
        });
      const terminals = yield* TerminalManager.TerminalManager;
      const own = (yield* terminals.listMetadata).filter(
        (terminal) =>
          terminal.threadId === threadId &&
          (input.terminalId === undefined || terminal.terminalId === input.terminalId),
      );
      if (input.terminalId !== undefined && own.length === 0)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "This thread has no terminal with that id.",
        });
      const read = own.slice(0, MAX_TERMINALS);
      const limits = {
        lines: input.lines ?? TERMINAL_READ_DEFAULT_LINES,
        chars: Math.floor(MAX_OUTPUT_CHARS / Math.max(1, read.length)),
      };
      return {
        terminals: yield* Effect.forEach(read, (terminal) =>
          history(terminal).pipe(
            Effect.map((raw) => ({
              terminalId: terminal.terminalId,
              label: terminal.label,
              status: terminal.status,
              ...terminalText(raw, limits),
            })),
            Effect.catch((error) => readFailed(terminal, error._tag)),
          ),
        ),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof TerminalToolkit.tools>;

export const layer = McpToolAccess.toLayer(TerminalToolkit, handlers);
