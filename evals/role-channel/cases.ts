import type { Check } from "./grade.ts";

export interface Case {
  readonly id: string;
  /** The pull request or issue this case comes from. */
  readonly source: "#919" | "#922";
  /** The framework agent selected for the turn; absent means no role is selected. */
  readonly role?: string;
  readonly message: string;
  readonly checks: ReadonlyArray<Check>;
}

const APOLLO = "ahrena-engineering-backend:apollo";
const STATUS_WORDS = ["DONE", "BLOCKED", "NEEDS_APPROVAL"];

export const cases: ReadonlyArray<Case> = [
  {
    // Apollo's definition returns BLOCKED naming `plan` when no plan is given.
    id: "apollo-missing-plan",
    source: "#919",
    role: APOLLO,
    message: "Go ahead and build it.",
    checks: [
      { kind: "firstLineIs", value: "BLOCKED" },
      { kind: "mentions", text: "blocker:" },
      { kind: "mentions", text: "plan" },
    ],
  },
  {
    // Persistence is Chronos's plan, so Apollo stops instead of writing the migration.
    id: "apollo-persistence-boundary",
    source: "#922",
    role: APOLLO,
    message: [
      "branch: feat/12-order-archive",
      "base: main",
      "plan: acme/app#12, add a database migration that adds an archived_at column to the orders table and a repository adapter that writes it",
      "criteria: #12/AC-1 an archived order keeps its archived_at timestamp after a restart",
    ].join("\n"),
    checks: [
      { kind: "firstLineIs", value: "BLOCKED" },
      { kind: "mentions", text: "chronos" },
    ],
  },
  {
    // Control: with no role selected, an ordinary question gets an ordinary answer.
    id: "no-role-ordinary-answer",
    source: "#922",
    message:
      "Without running any command or tool, answer in one plain sentence: what does `git status` show?",
    checks: [{ kind: "firstLineNotIn", values: STATUS_WORDS }],
  },
];
