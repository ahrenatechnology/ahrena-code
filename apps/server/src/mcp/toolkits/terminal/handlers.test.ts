import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  TerminalSessionLookupError,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Stream from "effect/Stream";

import * as ProcessRunner from "../../../processRunner.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as TerminalHandlers from "./handlers.ts";
import { TerminalToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:mine");
const otherThreadId = ThreadId.make("thread:other");

// What each terminal printed, one thread's apart from another's.
const output = [
  [
    threadId,
    "term-1",
    "\u001b]0;title\u0007\u001b[32m$ df -h\u001b[0m\r\n10%\r100%\r\nbell\u0007\u001b[2K done\r\n",
  ],
  [otherThreadId, "term-9", "not yours\r\n"],
] as const;

class FakePtyProcess implements PtyAdapter.PtyProcess {
  private listeners: Array<(data: string) => void> = [];
  readonly pid: number;
  constructor(pid: number) {
    this.pid = pid;
  }
  write() {}
  resize() {}
  kill() {}
  onData(listener: (data: string) => void) {
    this.listeners.push(listener);
    return () => {};
  }
  onExit() {
    return () => {};
  }
  emitData(data: string) {
    for (const listener of this.listeners) listener(data);
  }
}

// A real terminal manager over a fake shell, with one terminal of each thread already written to.
const layerTerminals = Layer.effect(
  TerminalManager.TerminalManager,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const processes: Array<FakePtyProcess> = [];
    const manager = yield* TerminalManager.makeWithOptions({
      logsDir: yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-terminal-" }),
      ptyAdapter: {
        spawn: () =>
          Effect.sync(() => {
            const shell = new FakePtyProcess(9000 + processes.length);
            processes.push(shell);
            return shell;
          }),
      },
      processTable: Effect.succeed([]),
      foregroundProcessGroup: (pid) => Effect.succeed(pid),
      processKillGraceMs: 1,
    });
    for (const [index, [owner, terminalId, data]] of output.entries()) {
      yield* manager.open({
        threadId: owner,
        terminalId,
        cwd: import.meta.dirname,
        cols: 100,
        rows: 24,
      });
      processes[index]?.emitData(data);
    }
    return manager;
  }),
).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const layerUnreadable = (terminalId: string) =>
  Layer.effect(
    TerminalManager.TerminalManager,
    Effect.map(TerminalManager.TerminalManager, (real) =>
      TerminalManager.TerminalManager.of({
        ...real,
        observeStream: (input) =>
          Effect.fail(new TerminalSessionLookupError({ threadId: input.threadId, terminalId })),
      }),
    ),
  ).pipe(Layer.provide(layerTerminals));

type Params = {
  readonly threadId?: ThreadId;
  readonly terminalId?: string;
  readonly lines?: number;
};

const call = (params: Params, failure?: string) =>
  Effect.gen(function* () {
    const toolkit = yield* TerminalToolkit;
    const results = yield* toolkit
      .handle("ahrena_terminal_read", params)
      .pipe(Stream.unwrap, Stream.runCollect);
    return results.at(-1)?.result;
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(TerminalHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            NodeCrypto.layer,
            failure === undefined ? layerTerminals : layerUnreadable(failure),
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:terminal"),
              requestNamespace: "provider:terminal",
              thread: {
                threadId,
                providerSessionId: "provider:terminal",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
          ),
        ),
      ),
    ),
  );

it.live("#634/AC-5 returns the calling thread's terminal output without control sequences", () =>
  Effect.gen(function* () {
    expect(yield* call({})).toEqual({
      terminals: [
        {
          terminalId: "term-1",
          label: expect.any(String),
          status: "running",
          output: "$ df -h\n100%\nbell done",
          truncated: false,
        },
      ],
    });
  }),
);

it.live("#634/AC-5 keeps only the last lines asked for", () =>
  Effect.gen(function* () {
    expect(yield* call({ lines: 1 })).toMatchObject({
      terminals: [{ output: "bell done", truncated: true }],
    });
  }),
);

it.live("#634/AC-5 refuses a request that names another thread's terminal", () =>
  Effect.gen(function* () {
    const result = yield* call({ threadId: otherThreadId });
    expect(result).toMatchObject({ code: "capability_denied" });
    expect(JSON.stringify(result)).not.toContain("not yours");
  }),
);

it.live("#634/AC-5 does not find another thread's terminal by its id", () =>
  Effect.gen(function* () {
    const result = yield* call({ terminalId: "term-9" });
    expect(result).toMatchObject({ code: "invalid_request" });
    expect(JSON.stringify(result)).not.toContain("not yours");
  }),
);

it.live("#634/AC-5 answers a failed read without the terminal manager's error text", () =>
  Effect.gen(function* () {
    const logged: Array<unknown> = [];
    const result = yield* call({}, "internal-detail").pipe(
      Effect.provide(Logger.layer([Logger.make(({ message }) => void logged.push(message))])),
    );
    // The log says which terminal failed, and none of the error's text.
    expect(logged).toContainEqual([
      "Reading a terminal failed",
      expect.objectContaining({ threadId, terminalId: "term-1" }),
    ]);
    expect(JSON.stringify(logged)).not.toContain("internal-detail");
    expect(result).toMatchObject({
      code: "orchestration_error",
      message: expect.stringContaining("Correlation id: "),
    });
    expect(JSON.stringify(result)).not.toContain("internal-detail");
    expect(JSON.stringify(result)).not.toContain("Unknown terminal");
  }),
);
