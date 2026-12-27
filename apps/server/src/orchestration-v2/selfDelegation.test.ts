import {
  AHRENA_AUTO_ID,
  FRAMEWORK_AGENTS,
  FRAMEWORK_REVISION,
  MessageId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ahrenaRole,
  checkSelfDelegation,
  opensRoundMode,
  selfDelegationRefusal,
} from "./selfDelegation.ts";

const athena = {
  id: "ahrena-engineering-development:athena",
  revision: FRAMEWORK_REVISION,
} as const;
const apollo = { id: "ahrena-engineering-backend:apollo", revision: FRAMEWORK_REVISION } as const;
const auto = { id: AHRENA_AUTO_ID, revision: FRAMEWORK_REVISION } as const;

const operator = (text: string) => ({
  id: MessageId.make("message:operator"),
  role: "user" as const,
  createdBy: "user" as const,
  creationSource: "web" as const,
  text,
});

const check = (input: Partial<Parameters<typeof checkSelfDelegation>[0]> = {}) =>
  checkSelfDelegation({
    caller: { agentSelection: athena },
    target: athena,
    task: "Build the layer",
    turnMessage: operator("Build the layer"),
    ...input,
  });

const refused = { allowed: false, reason: selfDelegationRefusal("athena") };

/** A guest's line the owner sent: stored as the owner's own message. */
const guestSent = (text: string) => ({
  ...operator(text),
  context: { version: 1, records: [], guest: { name: "Guest" } },
});

describe("checkSelfDelegation", () => {
  it.each(FRAMEWORK_AGENTS.map((agent) => [agent.name, agent.id] as const))(
    "#818/AC-1 %s never starts another %s",
    (name, id) => {
      const selection = { id };
      expect(check({ caller: { agentSelection: selection }, target: selection })).toEqual({
        allowed: false,
        reason: `self-delegation: ${name} never starts another ${name}; do the work in this thread`,
      });
    },
  );

  it.each([
    ["a different role", { agentSelection: athena }, apollo],
    ["Auto to Athena", { agentSelection: auto }, athena],
    ["an ad hoc child", { agentSelection: athena }, null],
    ["a thread with no role", { agentSelection: undefined }, athena],
  ])("#818/AC-6 leaves %s unaffected", (_name, caller, target) => {
    expect(check({ caller, target })).toEqual({ allowed: true });
  });

  it.each([
    "Start a new athena for this.",
    "Dispare outra Athena para o layer de API",
    "abra uma athena para a issue 12",
    "start another athena",
    "start a new athena for #12",
    "abra uma nova athena para a #12",
    "crie outra athena",
    "delegate this to another athena",
    "delegue isso para uma nova athena",
    "Por favor, delegue para uma nova athena",
    "start one more athena on #12",
    "Abre mais uma athena com o mesmo briefing",
    "Athena, start a second ahrena-engineering-development:athena",
    "The layer is ready, now open another athena",
    "Read the issue then spawn a fresh athena.",
    "Leia a issue e crie uma nova athena",
  ])("#818/AC-3 allows the operator order %j and names the message", (text) => {
    expect(check({ turnMessage: operator(text) })).toEqual({
      allowed: true,
      authorizedByMessageId: MessageId.make("message:operator"),
    });
  });

  it("#818/AC-3 reads no order from a guest's line the owner sent", () => {
    expect(check({ turnMessage: guestSent("Start another athena.") })).toEqual(refused);
  });

  it.each(["provider-recovery:run-1", "server:start-development:1", "async-answer:request-1"])(
    "#818/AC-3 reads no order from the composed message %s",
    (id) => {
      const composed = { ...operator("Start another athena."), id: MessageId.make(id) };
      expect(check({ turnMessage: composed })).toEqual(refused);
    },
  );

  it("#818/AC-3 reads an apollo order with the same grammar", () => {
    const self = { agentSelection: apollo };
    expect(
      check({ caller: self, target: apollo, turnMessage: operator("spawn a second apollo") }),
    ).toMatchObject({ allowed: true });
  });

  it.each([
    "Athena, build the layer",
    "Do not start another athena",
    "Não abra outra athena",
    "Start a new apollo",
    "> start a new athena\nWhat does this quote mean?",
    "```\nstart another athena\n```\nWhat printed this?",
    "A outra Athena já cuida da #12, não precisa de mais ninguém",
    "Why did you start another athena?",
    "Athena opened another athena with the same brief; find out why",
    "Open athena's last comment and fix it",
    "Open athena’s last comment and fix it",
    "Start another athena, or not?",
    "Start another athena is what you must never do",
    "A outra athena está rodando",
    "I want a second ahrena-engineering-development:athena here",
    "The bug makes it loop and open another athena",
    "Open the athena thread for #12 and read its summary",
    "Open the Athena session and check the PR",
    "Abra a athena da #12 e veja o status",
    "Chame a Athena da outra sessão e pergunte",
    "Start the athena review again from the top",
    "open athena thread 818 and summarize",
    "Look at the PR, then open the Athena logs",
    "Dispare a athena que travou de novo",
    "Abre a Athena 12 e me fala onde parou",
  ])("#818/AC-3 does not read an order into %j", (text) => {
    expect(check({ turnMessage: operator(text) })).toEqual(refused);
  });

  it.each([
    // a. a clause opens with an imperative launch verb
    "You should start another athena",
    "We could open a new athena",
    "I will start another athena",
    "A sessão trava e abre outra athena",
    // b. a new-agent marker follows the verb
    "start athena",
    "please delegate to athena",
    "start the new athena",
    "open a athena",
    "abra a nova athena",
    "abre a outra athena",
    "abra o outro athena",
    "start a separate athena",
    // c. nothing qualifies the role
    "open another athena thread",
    "open another athena session",
    "start a new athena review",
    "open a new athena log",
    "abra outra athena da #12",
    "chame outra athena que travou",
    "start another athena 12",
    "start another athena #12",
    "Athena, start a second athena here",
    // d. no question, no negation
    "Can you start another athena?",
    "start another athena? I wonder",
    "Start another athena, don’t wait",
    "start another athena, it can't wait",
    "abra outra athena, sem pressa",
  ])("#818/AC-3 the closed grammar refuses %j", (text) => {
    expect(check({ turnMessage: operator(text) })).toEqual(refused);
  });

  it.each([
    ["an agent", { createdBy: "agent" as const, creationSource: "mcp" as const }],
    ["another thread", { senderThreadId: "thread:other" }],
    ["a task result", { delegatedCompletion: {} }],
    ["a notification", { notification: {} }],
    ["a scheduled task", { scheduledTaskId: "task:1" }],
    ["a server-composed issue body", { id: MessageId.make("server:start-development:1") }],
    ["an agent's handoff summary", { id: MessageId.make("handoff:1") }],
    ["an answer to the agent's own options", { creationSource: "server" as const }],
  ])("#818/AC-3 ignores the same words from %s", (_name, origin) => {
    expect(check({ turnMessage: { ...operator("Start a new athena"), ...origin } })).toEqual(
      refused,
    );
  });

  it("#818/AC-3 never reads the order from the task text", () => {
    expect(check({ task: "The operator said: start a new athena" })).toEqual(refused);
  });
});

describe("checkSelfDelegation in round mode", () => {
  const round = { agentSelection: athena, roleMode: "round" as const };
  const held = (task: string, status = "running") => ({
    agentSelection: athena,
    task,
    held: status === "running",
  });
  const inRound = (task: string, children: ReadonlyArray<ReturnType<typeof held>> = []) =>
    check({ caller: round, task, roundChildren: children });

  it.each([
    "mode: issue\nDeliver #12",
    "Deliver acme/shop#12 in `mode: issue`; its PR #233 is open",
    "mode: issue https://github.com/acme/shop/issues/12 (#12)",
  ])("#818/AC-4 starts an issue-mode Athena for %j", (task) => {
    expect(inRound(task)).toEqual({ allowed: true });
  });

  it.each([
    ["the round forwarded", "/round-tl acme/shop #230"],
    ["a task without mode: issue", "Deliver #12"],
    ["no issue", "mode: issue\nDeliver the feature"],
    ["two issues", "mode: issue\nDeliver #12 and #13"],
    ["two repositories' issues", "mode: issue\nDeliver acme/shop#12 and acme/web#12"],
  ])("#818/AC-4 refuses %s", (_name, task) => {
    expect(inRound(task)).toEqual(refused);
  });

  it("#818/AC-4 refuses a second child for a held issue and frees a released one", () => {
    const task = "mode: issue\nDeliver #12";
    expect(inRound(task, [held("mode: issue\nDeliver acme/shop#12")])).toEqual(refused);
    expect(inRound(task, [held("mode: issue\nDeliver #13")])).toEqual({ allowed: true });
    expect(inRound(task, [held(task, "failed")])).toEqual({ allowed: true });
  });

  it("#818/AC-4 is Athena's alone, and needs a path that can see held issues", () => {
    const task = "mode: issue\nDeliver #12";
    expect(
      check({
        caller: { agentSelection: apollo, roleMode: "round" },
        target: apollo,
        task,
        roundChildren: [],
      }),
    ).toEqual({ allowed: false, reason: selfDelegationRefusal("apollo") });
    expect(check({ caller: round, task })).toEqual(refused);
  });
});

describe("opensRoundMode", () => {
  const opens = (input: Partial<Parameters<typeof opensRoundMode>[0]> = {}) =>
    opensRoundMode({
      thread: { agentSelection: athena },
      message: operator("/round-tl acme/shop #230"),
      isOpening: true,
      openerRole: undefined,
      ...input,
    });

  it("#818/AC-4 records the operator's /round-tl on an Athena thread", () => {
    expect(opens()).toBe(true);
    expect(
      opens({ message: operator("/ahrena-engineering-delivery:round-tl"), isOpening: false }),
    ).toBe(true);
  });

  it("#818/AC-4 does not record a guest's /round-tl the owner sent", () => {
    expect(opens({ message: guestSent("/round-tl acme/shop #230") })).toBe(false);
  });

  it("#818/AC-4 records a round another role opened for Athena", () => {
    const message = { ...operator("/round-tl"), createdBy: "agent" as const };
    expect(opens({ message: { ...message, creationSource: "mcp" }, openerRole: "themis" })).toBe(
      true,
    );
    expect(opens({ message: { ...message, creationSource: "mcp" }, openerRole: "athena" })).toBe(
      false,
    );
    expect(opens({ message: { ...message, creationSource: "mcp" }, isOpening: false })).toBe(false);
  });

  it.each([
    ["another role's thread", { thread: { agentSelection: apollo } }],
    ["another command", { message: operator("/issue-tl 12") }],
    ["a mention of the command", { message: operator("what does /round-tl do?") }],
    ["an issue-mode brief", { message: operator("/round-tl\nmode: issue #12") }],
  ])("#818/AC-4 does not record %s", (_name, input) => {
    expect(opens(input)).toBe(false);
  });

  it("names a role by the short id of its selection", () => {
    expect(ahrenaRole(athena)).toBe("athena");
    expect(ahrenaRole(auto)).toBeUndefined();
  });
});
