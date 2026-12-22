import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { requireChildTitle } from "./requireChildTitle.ts";

type Services = Parameters<typeof requireChildTitle>[0];
type Scope = Parameters<typeof requireChildTitle>[1];

// The gate reads only `thread.threadId`; building the full invocation scope would add nothing.
const thread = { thread: { threadId: ThreadId.make("thread:parent") } } as unknown as Scope;

const servicesWith = (messages: ReadonlyArray<Record<string, unknown>>, readFails = false) => {
  const stubs = {
    settings: { getSettings: Effect.succeed({ autoDisplayName: "" }) },
    threads: {
      getThreadRecords: () =>
        readFails
          ? Effect.fail({ _tag: "ReadFailure", detail: "db password=hunter2" })
          : Effect.succeed({ messages }),
    },
  };
  // Only `getSettings` and `getThreadRecords` are stubbed: they are the only calls the gate makes.
  return stubs as unknown as Services;
};

it.effect("#551/AC-3 compares the title with the latest message the person wrote", () =>
  Effect.gen(function* () {
    const services = servicesWith([
      { role: "user", text: "Fix the login redirect loop" },
      { role: "user", text: "Agent woke up", notification: { source: { kind: "system" } } },
    ]);
    const copied = yield* requireChildTitle(services, thread, "Fix the login redirect loop").pipe(
      Effect.flip,
    );
    expect(copied).toMatchObject({ code: "invalid_request" });
    expect(copied.message).toContain("copies the user's message");
    expect(yield* requireChildTitle(services, thread, "Login redirect loop (#12)")).toBe(
      "Login redirect loop (#12)",
    );
  }),
);

it.effect("#551/AC-1 checks the title alone when the caller has no thread", () =>
  Effect.gen(function* () {
    const services = servicesWith([]);
    expect(yield* requireChildTitle(services, { thread: undefined }, "  Audit billing  ")).toBe(
      "Audit billing",
    );
    const missing = yield* requireChildTitle(services, { thread: undefined }, undefined).pipe(
      Effect.flip,
    );
    expect(missing.message).toContain("`title` is required");
  }),
);

it.effect("tells the agent a thread read failed without echoing the cause", () =>
  Effect.gen(function* () {
    const failure = yield* requireChildTitle(servicesWith([], true), thread, "Audit billing").pipe(
      Effect.flip,
    );
    expect(failure).toMatchObject({ code: "orchestration_error" });
    expect(failure.message).not.toContain("hunter2");
  }),
);
