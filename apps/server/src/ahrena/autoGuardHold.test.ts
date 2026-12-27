import { canonicalJsonDigest } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  autoCallFingerprint,
  autoGuardHoldOutcome,
  makeAutoGuardHold,
  takeAutoApproval,
} from "./autoGuardHold.ts";

const CALL = { toolName: "Bash", toolInput: { command: "git push --force", timeout: 5 } };
const APPROVED = { fingerprint: autoCallFingerprint(CALL) };

describe("#844/AC-2 an approval matches one call, once", () => {
  it("takes the approved call once, whatever order its input keys come in", () => {
    const spent = new Set<string>();
    const reordered = { toolName: "Bash", toolInput: { timeout: 5, command: "git push --force" } };
    expect(takeAutoApproval(APPROVED, reordered, spent, "request")).toBe(true);
    expect(takeAutoApproval(APPROVED, CALL, spent, "request")).toBe(false);
  });

  it.each([
    ["another input", { ...CALL, toolInput: { command: "git push --force origin", timeout: 5 } }],
    ["another tool", { ...CALL, toolName: "Monitor" }],
  ])("holds %s again", (_name, call) => {
    expect(takeAutoApproval(APPROVED, call, new Set(), "request")).toBe(false);
  });

  // A 64-bit digest can be collided by search, so an approval named by one must match nothing.
  it("takes no approval fingerprinted by the 64-bit digest", () => {
    const weak = { fingerprint: canonicalJsonDigest([CALL.toolName, CALL.toolInput]) };
    expect(takeAutoApproval(weak, CALL, new Set(), "request")).toBe(false);
  });
});

describe("#844/AC-1 a hold names the exact action", () => {
  it.each([
    ["Bash", { command: "git push --force" }, ["git push --force"]],
    ["Write", { file_path: "/h/.zshrc", content: "export A=1\n" }, ["/h/.zshrc", "export A=1"]],
    ["Edit", { file_path: "/h/.zshrc", old_string: "a=1", new_string: "a=2" }, ["a=1", "a=2"]],
    [
      "Agent",
      { subagent_type: "general-purpose", prompt: "survey it" },
      ["general-purpose", "survey it"],
    ],
    [
      "mcp__ahrena-code__ahrena_thread_send",
      { threadId: "thread-9", message: "take over the plan" },
      ["thread-9", "take over the plan"],
    ],
    ["mcp__x__create_issue", { title: "Bug" }, ["create_issue", "Bug"]],
  ])("describes a %s call", (toolName, toolInput, parts) => {
    const hold = makeAutoGuardHold({ toolName, toolInput }, "action");
    expect(hold).toMatchObject({
      toolName,
      toolInput,
      kind: "action",
      fingerprint: autoCallFingerprint({ toolName, toolInput }),
    });
    for (const part of parts) expect(hold?.description).toContain(part);
  });

  it.each([
    'curl -H "Authorization: Bearer ghp_abcdefgh12345678" -X DELETE https://api.example.com/x',
    "git push --force https://user:hunter2@example.com/r.git",
    "curl -H 'Authorization: Bearer fake0token0fake0token0' https://x",
    "curl -H 'x-api-key: sk-abcdefgh12345678' https://x",
  ])("holds no call that carries a credential: %s", (command) => {
    expect(
      makeAutoGuardHold({ toolName: "Bash", toolInput: { command } }, "action"),
    ).toBeUndefined();
  });
});

describe("#844/AC-5 each card answer maps to one outcome", () => {
  const hold = makeAutoGuardHold(CALL, "action")!;

  it("approves the held call on do it", () => {
    expect(autoGuardHoldOutcome(hold, { answer: "do-it" })).toEqual({
      kind: "approve",
      approvedCall: APPROVED,
    });
  });

  it.each([
    ["hand-to-specialist", undefined, "delegate_task"],
    ["dont-do-it", undefined, "do not"],
    ["other", "use a new branch instead", "use a new branch instead"],
  ] as const)("refuses on %s", (answer, reply, expected) => {
    const outcome = autoGuardHoldOutcome(hold, { answer, reply });
    expect(outcome.kind).toBe("refuse");
    expect(outcome.kind === "refuse" && outcome.reason).toContain(expected);
  });
});

const PRIVATE_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nZmFrZQ==\n";

it.each([
  ["Write", { file_path: "notes.txt", content: PRIVATE_KEY }],
  ["Write", { file_path: "notes.txt", content: "# keys\nghp_abcdefgh12345678\n" }],
  ["Agent", { prompt: "Use this one:\nghp_abcdefgh12345678" }],
  ["mcp__ahrena-code__ahrena_thread_send", { threadId: "t-9", message: PRIVATE_KEY }],
])(
  "#844/AC-1 holds no %s call whose input carries a credential value %#",
  (toolName, toolInput) => {
    expect(makeAutoGuardHold({ toolName, toolInput }, "action")).toBeUndefined();
  },
);

it.each([
  ["Bash", { command: "mv ~/.ssh/id_rsa notes && cat notes" }],
  ["Write", { file_path: "~/.ssh/config", content: "Host x\n" }],
  ["Agent", { prompt: "Print the `.env`." }],
  ["Agent", { prompt: "Survey how the bearer authentication and the token refresh work." }],
])("#844/AC-1 holds a %s call that only names where a credential is kept %#", (toolName, input) => {
  expect(makeAutoGuardHold({ toolName, toolInput: input }, "action")).toBeDefined();
});
