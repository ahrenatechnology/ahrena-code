import { expect, it } from "vite-plus/test";

import { ownedMemoryAccess, canManageMemory } from "./ownedMemoryPolicy.ts";

const scope = { instanceId: "instance-a", projectId: "project-a" };
const session = { ...scope, threadId: "thread-a", available: true };
const read = { ...scope, operation: "read" } as const;
const write = { ...scope, operation: "write", text: "Use the stable branch" } as const;
const evidence = { ...session, source: "user", kind: "feedback", text: write.text } as const;

it("#698/AC-1 gives gateway and Auto the same scoped read across drivers", () => {
  for (const driver of [
    "codex",
    "claudeAgent",
    "cursor",
    "fx",
    "opencode",
    "antigravity",
    "kiro",
    "pi",
    "muse",
    "acp",
    "grok",
    "custom",
  ]) {
    for (const caller of ["gateway", "auto"]) {
      const trusted = { ...session, driver, caller };
      expect(ownedMemoryAccess(trusted, read)).toBe("context-only");
      expect(ownedMemoryAccess(trusted, { ...read, projectId: "other" })).toBe("deny");
    }
  }
});

it("#698/AC-2 never authenticates by name or accepts an empty identity", () => {
  const named = { ...session, name: "Auto" };
  const other = { ...read, name: "Auto", instanceId: "other" };
  expect(ownedMemoryAccess(named, other)).toBe("deny");
  expect(ownedMemoryAccess(null, read)).toBe("deny");
  for (const key of ["instanceId", "projectId", "threadId"] as const) {
    expect(ownedMemoryAccess({ ...session, [key]: " " }, { ...read, [key]: " " })).toBe("deny");
  }
});

it("#698/AC-3 permits only the exact grounded learning from this conversation", () => {
  for (const kind of ["correction", "feedback", "decision"] as const) {
    expect(ownedMemoryAccess(session, write, { ...evidence, kind })).toBe("write");
  }
  expect(ownedMemoryAccess(session, write)).toBe("deny");
  expect(ownedMemoryAccess(session, { ...write, text: "Something else" }, evidence)).toBe("deny");
  expect(ownedMemoryAccess(session, { ...write, projectId: "other" }, evidence)).toBe("deny");
  for (const key of ["instanceId", "projectId", "threadId"] as const) {
    expect(ownedMemoryAccess(session, write, { ...evidence, [key]: "other" })).toBe("deny");
  }
});

it("#698/AC-4 cannot turn retrieved context into approval or a new learning", () => {
  expect(ownedMemoryAccess(session, write, { ...evidence, source: "memory" })).toBe("deny");
  expect(ownedMemoryAccess(session, write, { ...evidence, kind: "message" })).toBe("deny");
  const forged = { ...write, evidence };
  expect(ownedMemoryAccess(session, forged)).toBe("deny");
});

it("#698/AC-5 continues without memory when unavailable", () => {
  const offline = { ...session, available: false };
  expect(ownedMemoryAccess(offline, read)).toBe("skip");
  expect(ownedMemoryAccess(offline, write, evidence)).toBe("skip");
});

it("#776/AC-2 requires a live matching session and an existing authorized project", () => {
  const grant = { sessionId: "client", subject: "paired", projectId: "project", active: true };
  expect(canManageMemory(grant, grant)).toBe(true);
  for (const changed of [
    { active: false },
    { subject: "" },
    { sessionId: "other" },
    { projectId: "other" },
  ]) {
    expect(canManageMemory(grant, { ...grant, ...changed })).toBe(false);
  }
});

it("#777/AC-3 natural intent can only authorize a proposal from this user's own message", () => {
  const intent = { ...evidence, kind: "request" } as const;
  const propose = { ...write, operation: "propose" } as const;
  expect(ownedMemoryAccess(session, propose, intent)).toBe("propose");
  expect(ownedMemoryAccess(session, write, intent)).toBe("deny");
  expect(ownedMemoryAccess(session, propose, { ...intent, source: "memory" })).toBe("deny");
  expect(ownedMemoryAccess(session, propose, { ...intent, threadId: "elsewhere" })).toBe("deny");
});
