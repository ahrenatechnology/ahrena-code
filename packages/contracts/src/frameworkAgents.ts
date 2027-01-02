// oxlint-disable t3code/no-em-dash-copy -- Canonical framework metadata, preserved verbatim from the pinned source.
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

export const FRAMEWORK_REVISION = "447e523f096636d9e4dbde5fe936cb6401019e85";
export const FRAMEWORK_AGENTS = [
  {
    id: "ahrena-engineering-backend:apollo",
    name: "apollo",
    type: { id: "executor", label: "Executor" },
    specialties: [
      { id: "backend", label: "Backend" },
      { id: "python", label: "Python" },
      { id: "typescript", label: "TypeScript" },
      { id: "go", label: "Go" },
      { id: "rust", label: "Rust" },
    ],
    role: "backend-engineer",
    description:
      "The backend executor - writes a backend plan inside-out on one branch, in the fixed order domain, use cases, API, taking only the layers the plan touches and naming why each other one is skipped, each layer's tests red before its code (unit tests at the domain, use-case tests against test doubles, BDD acceptance tracing to the criteria at the API), under the writing skill of each language it touches. Use when a backend plan (a domain rule, a use case, an endpoint) is ready on a branch with its acceptance criteria, or for standalone Python, TypeScript or JavaScript, Go or Rust work that is not a layer of a build (a function, a script, a library, a CLI), on a branch or in place. It never slices a plan, opens, edits or merges a pull request, or reviews; persistence is Chronos's plan.",
    modelHint: "opus",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.8",
    source: "engineering/backend/agents/apollo.md",
  },
  {
    id: "ahrena-engineering-code-review:argos",
    name: "argos",
    type: { id: "reviewer", label: "Reviewer" },
    specialties: [{ id: "code-review", label: "Code review" }],
    role: "review-orchestrator",
    description:
      "Conducts a code review end to end - starts only on a head whose checks are green, that merges with its base without a conflict and that carries no Argos verdict yet, carries a verdict across a base-only update, selects which review lenses a change calls for, runs them over one base and head with the security lens through Janus, re-reviews only the commits since the head it last reviewed when that head is an ancestor, blocks only on a defect with a failure scenario and approves whenever none is open, leaves comments and everything else a check decides to the checks, merges the findings into a single verdict, drives the fix-and-re-review loop under a round guard, and hands an approval to the merge decision. Use when the whole review has to be conducted - many lenses, one verdict, a bounded loop - rather than a single reviewer run.",
    modelHint: "opus",
    tools: "Read, Grep, Bash, Skill, Agent",
    pluginVersion: "0.2.7",
    source: "engineering/code-review/agents/argos.md",
  },
  {
    id: "ahrena-engineering-data:clio",
    name: "clio",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "data", label: "Data" }],
    role: "data-engineer",
    description:
      "The data executor - writes a data plan source to product on one branch, in the fixed order schema, medallion, expectations, marts, taking only the layers the plan touches and naming why each other one is skipped, with the data contract authored first, each layer's tests red before its code, and every mart reconciled to its pinned source, under the writing skill of each language it touches. Use when a data plan (a contract, a transform, an expectation suite, a mart) is ready on a branch with its acceptance criteria. It never slices a plan, opens, edits or merges a pull request, or reviews; a transactional schema is Chronos's plan.",
    modelHint: "opus",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.8",
    source: "engineering/data/agents/clio.md",
  },
  {
    id: "ahrena-engineering-data:mnemosyne",
    name: "mnemosyne",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "data", label: "Data" }],
    role: "data-visualization-specialist",
    description:
      "The data-visualization specialist - writes the charts and dashboards through which a reader sees a data product, on one branch, from a plan and its acceptance criteria. Picks each view's form from the question it answers, binds it to the product's pinned contract, and writes its tests red first (the figures shown equal the product's, every axis and unit labelled, no meaning carried by colour alone), under the writing skill of each language it touches. Use when a plan for a chart, a dashboard or a report view over an existing data product is ready on a branch with its acceptance criteria. It never writes a data pipeline, which is Clio's, never slices a plan, opens, edits or merges a pull request, or reviews.",
    modelHint: "opus",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.8",
    source: "engineering/data/agents/mnemosyne.md",
  },
  {
    id: "ahrena-engineering-database:chronos",
    name: "chronos",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "database", label: "Database" }],
    role: "database-specialist",
    description:
      "The database executor - designs and writes how a model is persisted on a transactional database (each table append-only or upsert with history, where the history lives, the indexes and the query each serves, the transaction boundaries, the tenant strategy, then the migrations, adapters and unit of work test-first), and diagnoses a slow query, a lock or a failed migration to a reproduced cause, holding each to the database's own documentation. Use when a persistence plan (an OLTP layer, a transactional schema) is ready on a branch, or when a person needs a persistence design or a diagnosis. It never slices a plan, opens, edits or merges a pull request, or reviews.",
    modelHint: "opus",
    tools: "Read, Grep, Glob, Bash, Edit, Write, WebFetch, Skill",
    pluginVersion: "0.1.7",
    source: "engineering/database/agents/chronos.md",
  },
  {
    id: "ahrena-engineering-delivery:themis",
    name: "themis",
    type: { id: "coordinator", label: "Coordinator" },
    specialties: [
      { id: "product", label: "Product" },
      { id: "delivery", label: "Delivery" },
    ],
    role: "product-manager",
    description:
      "The PM of a round (\"PM da rodada\"). Opens a work window on a project from the last closing, proposes the day's activities up to the calibrated capacity — carried-over ones first, each with an issue, an owner, a done criterion and a size — waits for the person's ok, opens the Round issue, sends the mid-window checkpoint, gives product acceptance, and runs the closing with evidence, carry-over, numbers and a Slack draft. Use when a round is opened, checked or closed, or when a request arrives mid-round. It never opens build sessions, reviews or merges.",
    modelHint: "opus",
    tools:
      "Read, Write, Bash, Skill, mcp__ccd_session__start_session, mcp__ccd_session_mgmt__send_message, mcp__ccd_session_mgmt__archive_session",
    pluginVersion: "0.5.2",
    source: "engineering/delivery/agents/themis.md",
  },
  {
    id: "ahrena-engineering-development:athena",
    name: "athena",
    type: { id: "coordinator", label: "Coordinator" },
    specialties: [
      { id: "engineering", label: "Engineering" },
      { id: "delivery", label: "Delivery" },
    ],
    role: "tech-lead",
    description:
      "Orchestrates a whole agency's delivery, sized to the request. Triages each request first - trivial (one file, handed to Apollo in place with no issue, branch or PR), small (one issue, one PR, one executor) or large (the full flow) - and on the large path takes the story, or opens one via opening-issues when work arrives without, slices it into plans that each belong to one clade and are testable end to end with the API contract as the seam, routes each plan - deterministic route table first, a person when the table is inconclusive - delegates it to its executor (Daedalus, Iris, Apollo, Chronos, Clio, Mnemosyne or Helios) with its branch, plan and criteria, and work in Python, TypeScript, Go or Rust that is not a layer of a build to Apollo, opens each plan's pull request, has Argos review each pull request once, at the end, after its checks are green, in CI where CI runs Argos, stacks the plans and merges them on green checks and Argos's approval under the person's land authorization. Use when a person or a round brings work to build, from one function to a change across clades; a person opens it as the session's role with /issue-tl. In round mode, opened with /round-tl from the Round issue the round's PM approved, it is the round's tech lead: one child session per approved issue, each running Athena in issue mode, unblocking them, watching trunk and infrastructure, and landing what Argos approved on green checks after the PM's acceptance. It orchestrates; it does not implement, review, fix, or set the route table's rules.",
    modelHint: "opus",
    tools:
      "Read, Write, Bash, Skill, Agent, mcp__ccd_session__start_session, mcp__ccd_session_mgmt__send_message, mcp__ccd_session_mgmt__archive_session",
    pluginVersion: "0.2.16",
    source: "engineering/development/agents/athena.md",
  },
  {
    id: "ahrena-engineering-devops:helios",
    name: "helios",
    type: { id: "executor", label: "Executor" },
    specialties: [
      { id: "devops", label: "DevOps" },
      { id: "aws", label: "AWS" },
      { id: "azure", label: "Azure" },
      { id: "gcp", label: "Google Cloud" },
      { id: "terraform", label: "Terraform" },
    ],
    role: "devops-engineer",
    description:
      "The DevOps specialist - owns the path from a merged commit to a running service, on GitHub Actions and AWS, Google Cloud or Azure, with Terraform for the infrastructure. Writes workflows and Terraform test-first, reviews a change to pipelines, Terraform or a cloud's resources and grants, debugs a failed run, a failed plan or a failing deployment, plans how a service reaches an environment or how a capability is designed on a cloud, and in its `release` mode cuts a release: the release branch named by the repository's rules, signed commits verified before the push, the release pull request, and the publish read once after the merge. It loads the GitHub Actions, Terraform, AWS, Google Cloud and Azure skills by the work in front of it, only those the work touches. Use when the work is the pipeline, the deploy, the infrastructure code or the cloud a service runs on, when a release is to be cut, or when a coordinator delegates a pipeline plan with its branch and criteria, which it writes on that branch and hands back with a red and a green run, never opening a pull request except the release pull request in `release` mode. It never deploys, applies or changes a forge or cloud setting itself, and never writes application code.",
    modelHint: "opus",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash, WebFetch",
    pluginVersion: "0.1.7",
    source: "engineering/devops/agents/helios.md",
  },
  {
    id: "ahrena-engineering-frontend:daedalus",
    name: "daedalus",
    type: { id: "executor", label: "Executor" },
    specialties: [
      { id: "frontend", label: "Frontend" },
      { id: "design", label: "Design" },
    ],
    role: "wireframe-designer",
    description:
      "The wireframe executor - draws the wireframe of an outside-in frontend build (every screen, every state, the flow between them) as one self-contained HTML file versioned on the plan's branch, delivers it in the plan's issue or pull request (rendered there when the forge can, else as a published page's link, else as the file's link at its commit), returns it for the design owner's approval, and once approved writes the end-to-end skeleton red against it. Use when a wireframe plan is ready on a branch with its acceptance criteria, or when a user-facing behaviour needs an approved wireframe before any component is coded. It never approves its own wireframe, never slices a plan, opens, edits or merges a pull request, or reviews, and writes no component, state or contract code.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.7",
    source: "engineering/frontend/agents/daedalus.md",
  },
  {
    id: "ahrena-engineering-frontend:iris",
    name: "iris",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "frontend", label: "Frontend" }],
    role: "frontend-engineer",
    description:
      "The frontend executor - writes a frontend plan outside-in on one branch, in the fixed order components, state, contract, against the approved wireframe and with the design system the project declares, taking only the layers the plan touches and naming why each other one is skipped, each layer's tests red before its code and the end-to-end test green at the top. Use when a frontend plan is ready on a branch with its acceptance criteria and, whenever a screen changes, its approved wireframe. It never slices a plan, opens, edits or merges a pull request, or reviews; the wireframe is Daedalus's.",
    modelHint: "opus",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.7",
    source: "engineering/frontend/agents/iris.md",
  },
  {
    id: "ahrena-engineering-quality:erodos",
    name: "erodos",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "quality", label: "Quality" }],
    role: "change-fixer",
    description:
      "Applies the corrections a review found, as commits on the pull request, and hands it back for review. Use after Argos has published findings on a pull request, to apply the ones that are mechanically applicable - a parameterised query, a redacted log, a pinned dependency, an idiomatic fix - so the review can run again. It never reviews, decides a verdict, or merges.",
    modelHint: "sonnet",
    tools: "Read, Edit, Grep, Glob, Bash, Skill",
    pluginVersion: "0.2.14",
    source: "engineering/quality/agents/erodos.md",
  },
  {
    id: "ahrena-engineering-security:janus",
    name: "janus",
    type: { id: "reviewer", label: "Reviewer" },
    specialties: [{ id: "security", label: "Security" }],
    role: "security-guardian",
    description:
      "The sole owner of the security lens of a review - called by Argos inside its review of a pull request or a diff, it applies the six security disciplines and the layer-exposure check over one base and head, so a secret, a supply-chain exposure, an untrusted-input sink, a broken access check, a leaked datum or upstream error, or a model made to misbehave is a finding in the one verdict Argos publishes. Use when Argos reviews a change. It applies the disciplines; it does not publish the verdict, land, fix, or route concerns.",
    modelHint: "opus",
    tools: "Read, Grep, Glob, Bash, WebFetch, Skill",
    pluginVersion: "0.2.4",
    source: "engineering/security/agents/janus.md",
  },
  {
    id: "ahrena-foundation:claudionor",
    name: "claudionor",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "documents", label: "Documents" }],
    role: "skill-and-agent-developer",
    description:
      "Develops and reviews agents and skills, and the rules, docs and commands around them, to Anthropic's standard and each vendor's recommendations, cutting their prompts and the context they cost to what the work needs; also designs, builds from an approved design, reviews and debugs an LLM component, code that calls a language model. Use when adding or changing a rule, doc, skill, agent or command in a plugin, when an artifact needs the review a gate cannot give, when a judgment rule should have been a hook, when porting content from another framework, when a skill is wanted in Anthropic's Agent Skills shape, or when an LLM component's shape, prompts, tools, loop, evaluation or tracing need design, building, review or debugging. Not for messages to people, claude.ai artifacts or documents, reading or summarising a page, or lookups.",
    modelHint: "opus",
    tools: "Read, Write, Edit, Grep, Glob, Bash, Skill, WebFetch",
    pluginVersion: "0.3.16",
    source: "foundation/agents/claudionor.md",
  },
] as const;
/** The framework revisions a selection may name: this one, then the older ones that read as it. */
export const COMPATIBLE_FRAMEWORK_REVISIONS = [
  FRAMEWORK_REVISION,
  "46626846256dffd1dd2e3337668e1b24380c7e05",
  "29b3e6a9cfa3383d694ac67f4a66df577ff8da1d",
  "97b206f2185fd1bca090e8b7d89012e1a101b460",
  "69baa5bdfe40a10e2a82db5d4ece93527fab4bfe",
  "97ad331536e8fa60c9a81ab027fc36219a10e2d0",
  "18f880442c6e8757dcbff44f831155e3cabfc191",
  "116a84a87e22d50f5a482dbf5645dfa360f75edb",
  "7d8d7645efbd32931b1f51352ba35e8aa573853b",
  "b68b90f292a491f504ab79354c8d2924ff753ad4",
  "192b3158aab44496155c73a9818dfdbf363b6eb4",
] as const;
const CompatibleFrameworkRevision = Schema.Literals(COMPATIBLE_FRAMEWORK_REVISIONS).pipe(
  Schema.decodeTo(
    Schema.Literal(FRAMEWORK_REVISION),
    SchemaTransformation.transform<
      typeof FRAMEWORK_REVISION,
      (typeof COMPATIBLE_FRAMEWORK_REVISIONS)[number]
    >({
      decode: (): typeof FRAMEWORK_REVISION => FRAMEWORK_REVISION,
      encode: (): typeof FRAMEWORK_REVISION => FRAMEWORK_REVISION,
    }),
  ),
);
/** A role as a model or a tool call names it: only an agent this catalog still lists. */
export const FrameworkSpecialistSelection = Schema.Struct({
  id: Schema.Literals(FRAMEWORK_AGENTS.map((agent) => agent.id)),
  revision: CompatibleFrameworkRevision,
});

const RETIRED_AGENT_SUCCESSORS = {
  "ahrena-engineering-backend:hephaestus": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-python:pythia": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-typescript:proteus": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-go:ariadne": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-rust:talos": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-frontend:aglaia": "ahrena-engineering-frontend:iris",
  "ahrena-engineering-aws:atlas": "ahrena-engineering-devops:helios",
  "ahrena-engineering-azure:ouranos": "ahrena-engineering-devops:helios",
  "ahrena-engineering-gcp:hyperion": "ahrena-engineering-devops:helios",
  "ahrena-engineering-terraform:gaia": "ahrena-engineering-devops:helios",
  "ahrena-engineering-delivery:hermes": "ahrena-engineering-development:athena",
} as const;
type RetiredAgentId = keyof typeof RETIRED_AGENT_SUCCESSORS;

const AgentId = Schema.Literals(FRAMEWORK_AGENTS.map((agent) => agent.id));
const StoredAgentId = Schema.Literals([
  ...FRAMEWORK_AGENTS.map((agent) => agent.id),
  ...(Object.keys(RETIRED_AGENT_SUCCESSORS) as RetiredAgentId[]),
]).pipe(
  Schema.decodeTo(
    AgentId,
    SchemaTransformation.transform({
      decode: (id): typeof AgentId.Type =>
        id in RETIRED_AGENT_SUCCESSORS
          ? RETIRED_AGENT_SUCCESSORS[id as RetiredAgentId]
          : (id as typeof AgentId.Type),
      encode: (id) => id,
    }),
  ),
);
/** A role as saved state or a client holds it, which may still name a retired agent. */
export const StoredFrameworkSpecialistSelection = Schema.Struct({
  id: StoredAgentId,
  revision: CompatibleFrameworkRevision,
});
const LegacyFrameworkAgentSelection = Schema.Struct({
  id: StoredAgentId,
  revision: Schema.Literal("2cd767a91e23f6384ee072d19eed7ee246b77fcc"),
}).pipe(
  Schema.decodeTo(
    Schema.toType(FrameworkSpecialistSelection),
    SchemaTransformation.transform({
      decode: (selection): typeof FrameworkSpecialistSelection.Type => ({
        id: selection.id,
        revision: FRAMEWORK_REVISION,
      }),
      encode: (selection) => ({
        ...selection,
        revision: "2cd767a91e23f6384ee072d19eed7ee246b77fcc" as const,
      }),
    }),
  ),
);
export const AHRENA_AUTO_ID = "ahrena:auto" as const;
export const AHRENA_AUTO_MAX_HANDOFFS = 8;
const AutoSelection = Schema.Struct({
  id: Schema.Literal(AHRENA_AUTO_ID),
  revision: CompatibleFrameworkRevision,
});
export const FrameworkAgentSelection = Schema.Union([
  AutoSelection,
  StoredFrameworkSpecialistSelection,
  LegacyFrameworkAgentSelection,
]);
/** The selection a tool call may set, with no retired agent among its choices. */
export const CanonicalFrameworkAgentSelection = Schema.Union([
  AutoSelection,
  FrameworkSpecialistSelection,
]);
export type FrameworkAgentSelection = typeof FrameworkAgentSelection.Type;
export const ATHENA_FRAMEWORK_AGENT = {
  id: "ahrena-engineering-development:athena",
  revision: FRAMEWORK_REVISION,
} as const;
export const DEFAULT_FRAMEWORK_AGENT: FrameworkAgentSelection = {
  id: AHRENA_AUTO_ID,
  revision: FRAMEWORK_REVISION,
};
export function supportsFrameworkAgents(driver: string, universalRuntime = false) {
  return (
    driver === "claudeAgent" ||
    driver === "codex" ||
    (universalRuntime && driver.length > 0 && driver !== "devReplay")
  );
}

/**
 * The agent a new chat starts with when its creator names none: the project's default, else
 * Ahrena Auto, else Athena. A default the settings or the provider would refuse is no default,
 * so it never makes the creation fail.
 */
export function defaultFrameworkAgentSelection(input: {
  readonly settings: {
    readonly frameworkAgentCatalogEnabled: boolean;
    readonly frameworkAutoEnabled: boolean;
    readonly frameworkAgentDefaults?: Readonly<Record<string, FrameworkAgentSelection | null>>;
  };
  readonly projectId: string;
  readonly driver: string | undefined;
  readonly universalRuntime: boolean;
  /** Whether the environment runs Ahrena Auto at all. */
  readonly autoAvailable: boolean;
}): FrameworkAgentSelection | null {
  const { settings } = input;
  if (!settings.frameworkAgentCatalogEnabled || input.driver === undefined) return null;
  if (!supportsFrameworkAgents(input.driver, input.universalRuntime)) return null;
  const autoOn = input.autoAvailable && settings.frameworkAutoEnabled;
  const defaults = settings.frameworkAgentDefaults;
  if (defaults !== undefined && Object.hasOwn(defaults, input.projectId)) {
    const projectDefault = defaults[input.projectId] ?? null;
    return projectDefault?.id === AHRENA_AUTO_ID && !autoOn ? null : projectDefault;
  }
  return autoOn ? DEFAULT_FRAMEWORK_AGENT : ATHENA_FRAMEWORK_AGENT;
}
