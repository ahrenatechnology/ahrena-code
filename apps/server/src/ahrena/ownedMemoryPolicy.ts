import type { OwnedMemoryPreferences } from "./OwnedMemoryPreferences.ts";
interface Scope {
  readonly instanceId: string;
  readonly projectId: string;
}

interface Conversation extends Scope {
  readonly threadId: string;
}

type Request = Scope &
  (
    | { readonly operation: "read" }
    | {
        readonly operation: "write" | "propose";
        readonly text: string;
      }
  );

interface Evidence extends Conversation {
  readonly source: "user" | "memory";
  readonly kind: "feedback" | "correction" | "decision" | "request" | "message";
  readonly text: string;
}

function matchesScope(session: Scope, target: Scope): boolean {
  return session.instanceId === target.instanceId && session.projectId === target.projectId;
}

function validId(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

// Gateway and Auto must resolve session and evidence independently of tool arguments.
// A read yields untrusted context only. Neither a name nor a driver identifies the owner.
export function ownedMemoryAccess(
  session: (Conversation & { readonly available: boolean }) | null,
  request: Request,
  evidence?: Evidence,
): "deny" | "skip" | "context-only" | "write" | "propose" {
  if (
    !session ||
    !validId(session.instanceId) ||
    !validId(session.projectId) ||
    !validId(session.threadId) ||
    !matchesScope(session, request)
  ) {
    return "deny";
  }
  if (session.available !== true) return "skip";
  if (request.operation === "read") return "context-only";
  if (
    (request.operation !== "write" && request.operation !== "propose") ||
    evidence?.source !== "user" ||
    !matchesScope(session, evidence) ||
    session.threadId !== evidence.threadId ||
    typeof request.text !== "string" ||
    request.text.trim() === "" ||
    request.text !== evidence.text
  ) {
    return "deny";
  }
  if (request.operation === "propose") return evidence.kind === "request" ? "propose" : "deny";
  return evidence.kind === "correction" ||
    evidence.kind === "feedback" ||
    evidence.kind === "decision"
    ? "write"
    : "deny";
}

interface MemoryPrincipal {
  readonly sessionId: string;
  readonly subject: string;
  readonly projectId: string;
}

export function canManageMemory(
  expected: MemoryPrincipal,
  current: MemoryPrincipal & { readonly active: boolean },
): boolean {
  return (
    current.active &&
    validId(expected.sessionId) &&
    validId(expected.subject) &&
    validId(expected.projectId) &&
    expected.sessionId === current.sessionId &&
    expected.subject === current.subject &&
    expected.projectId === current.projectId
  );
}

export function preferenceDecision(
  previous: OwnedMemoryPreferences,
  next: OwnedMemoryPreferences,
  installed: boolean,
): "unsupported" | "confirm" | "apply" {
  if ((next.semanticDedup && !next.localEmbeddings) || (next.localEmbeddings && !installed))
    return "unsupported";
  return next.observationRetentionDays !== null &&
    previous.observationRetentionDays !== next.observationRetentionDays
    ? "confirm"
    : "apply";
}

export function memoryEnvironment(value: OwnedMemoryPreferences): Readonly<Record<string, string>> {
  const interval = value.maintenance === "weekly" ? "604800" : "86400";
  return {
    AI_MEMORY_EMBEDDING_PROVIDER: value.localEmbeddings ? "local" : "none",
    ...(value.localEmbeddings ? { AI_MEMORY_EMBEDDING_MODEL: "all-MiniLM-L6-v2" } : {}),
    AI_MEMORY_DECAY__DEDUP_COLD_CLUSTERS: String(value.semanticDedup),
    AI_MEMORY_DECAY__COMPACT_COLD_EPISODIC: String(value.coldCompression),
    AI_MEMORY_DECAY__OBSERVATION_RETENTION_DAYS: String(value.observationRetentionDays ?? 0),
    AI_MEMORY_MAINTENANCE__ENABLED: String(value.maintenance !== "manual"),
    AI_MEMORY_MAINTENANCE__FORGET_SWEEP_INTERVAL_SECS: interval,
    AI_MEMORY_MAINTENANCE__LINT_INTERVAL_SECS: interval,
  };
}
