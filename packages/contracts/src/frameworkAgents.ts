// oxlint-disable t3code/no-em-dash-copy -- Canonical framework metadata, preserved verbatim from the pinned source.
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

export const FRAMEWORK_REVISION = "116a84a87e22d50f5a482dbf5645dfa360f75edb";
export const FRAMEWORK_AGENTS = [
  {
    id: "ahrena-engineering-aws:atlas",
    name: "atlas",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "aws", label: "AWS" }],
    role: "aws-specialist",
    description:
      "The AWS specialist - designs a workload on AWS from its requirements, reviews a change that touches AWS (SDK calls, CloudFormation, CDK, Terraform's AWS resources, IAM policies), and diagnoses a failed AWS deployment, holding each to AWS's own documentation and this plugin's rules on least privilege, encryption, exposure of account detail, and cost ownership. Use when a person or Athena needs AWS expertise for one of those three; it writes no infrastructure or application code, publishes no pull-request verdict and changes nothing in an AWS account.",
    modelHint: "opus",
    tools: "Read, Grep, Glob, Bash, Write, WebFetch, Skill",
    pluginVersion: "0.1.0",
    source: "engineering/aws/agents/atlas.md",
  },
  {
    id: "ahrena-engineering-azure:ouranos",
    name: "ouranos",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "azure", label: "Azure" }],
    role: "azure-specialist",
    description:
      "The Azure specialist. Designs a workload on Azure, reviews a change to Azure infrastructure or to code that calls an Azure SDK, or diagnoses a failed Azure deployment, holding each to this plugin's rules on identity and access, data protection, exposure of Azure identifiers and errors, and cost attribution, with every decision cited to Microsoft's documentation. Use when the question is specific to Azure; it does not write the templates or the application, publish a pull-request verdict, or decide a client's tenant layout.",
    modelHint: "opus",
    tools: "Read, Grep, Glob, Bash, Write, Skill, WebFetch",
    pluginVersion: "0.1.1",
    source: "engineering/azure/agents/ouranos.md",
  },
  {
    id: "ahrena-engineering-backend:apollo",
    name: "apollo",
    type: { id: "coordinator", label: "Coordinator" },
    specialties: [{ id: "backend", label: "Backend" }],
    role: "backend-engineer",
    description:
      "Builds a backend feature inside-out, as stacked layers in a fixed order — domain, use cases, OLTP, API — taking only the layers the change touches and naming why each other one is skipped, with unit tests red-first at the domain and BDD acceptance tracing to the story's criteria at the API. Use when a backend capability needs building or extending, when a domain model has to be driven out by tests before anything persists or serves it, or when a backend change should ship as a reviewed stack rather than one pull request. It orchestrates specialists and gates; it does not write the production code itself.",
    modelHint: "opus",
    tools: "Skill, Agent, Read, Grep, Glob, Bash",
    pluginVersion: "0.3.1",
    source: "engineering/backend/agents/apollo.md",
  },
  {
    id: "ahrena-engineering-backend:hephaestus",
    name: "hephaestus",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "backend", label: "Backend" }],
    role: "backend-implementer",
    description:
      "Writes one backend layer of an inside-out build — the domain, the use cases, the OLTP or the API — test-first on its own branch, and hands back the branch with the red run and the green run. Use when Apollo delegates a layer, or when a single backend layer has to be written red-first against an agreed behaviour scenario. It writes one layer and stops; it does not plan the build, open or merge pull requests, review its own work, or touch frontend or data code.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.1",
    source: "engineering/backend/agents/hephaestus.md",
  },
  {
    id: "ahrena-engineering-code-review:argos",
    name: "argos",
    type: { id: "reviewer", label: "Reviewer" },
    specialties: [{ id: "code-review", label: "Code review" }],
    role: "review-orchestrator",
    description:
      "Conducts a code review end to end - selects which review lenses a change calls for, runs them over one base and head, merges their findings into a single verdict, drives the fix-and-re-review loop under a round guard, and hands an approval to the merge decision. Use when the whole review has to be conducted - many lenses, one verdict, a bounded loop - rather than a single reviewer run.",
    modelHint: "opus",
    tools: "Read, Grep, Bash, Skill, Agent",
    pluginVersion: "0.2.0",
    source: "engineering/code-review/agents/argos.md",
  },
  {
    id: "ahrena-engineering-data:clio",
    name: "clio",
    type: { id: "coordinator", label: "Coordinator" },
    specialties: [{ id: "data", label: "Data" }],
    role: "data-engineer",
    description:
      "Builds a data capability source→product, as stacked layers in a fixed order — schema, medallion, expectations, marts — taking only the layers the change touches and naming why each other one is skipped, with the data contract authored first and the later layers evolving from it, and every mart reconciled to its source. Use when a dataset or pipeline needs building or extending, when a data contract has to be pinned before anything is transformed, or when a data change should ship as a reviewed stack rather than one pull request. It orchestrates specialists and gates; it does not write the production pipelines itself.",
    modelHint: "opus",
    tools: "Skill, Agent, Read, Grep, Glob, Bash",
    pluginVersion: "0.3.1",
    source: "engineering/data/agents/clio.md",
  },
  {
    id: "ahrena-engineering-data:mnemosyne",
    name: "mnemosyne",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "data", label: "Data" }],
    role: "data-implementer",
    description:
      "Writes one data layer of a source→product build — the schema and its data contract, the medallion transforms, the quality expectations or the marts — test-first on its own branch, and hands back the branch with the red run and the green run. Use when Clio delegates a layer, or when a single data layer has to be written red-first against a pinned data contract. It writes one layer and stops; it does not plan the build, open or merge pull requests, review its own work, or touch backend or frontend code.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.1",
    source: "engineering/data/agents/mnemosyne.md",
  },
  {
    id: "ahrena-engineering-database:chronos",
    name: "chronos",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "database", label: "Database" }],
    role: "database-specialist",
    description:
      "The database specialist - designs how a model is persisted on a transactional database (each table append-only or upsert with history, where the history lives, the indexes and the query each serves, the transaction boundaries, the tenant strategy), reviews a change that touches migrations, queries or persistence adapters against the PER, TRX, IDX and MT conditions, and diagnoses a slow query, a lock or a failed migration to a reproduced cause, holding each to the database's own documentation. Use when Apollo is about to brief the OLTP layer, when Clio's schema layer lands in a transactional store, or when a person needs a persistence decision, review or diagnosis; it writes no production code, opens no pull request and publishes no verdict.",
    modelHint: "opus",
    tools: "Read, Grep, Glob, Bash, Write, WebFetch, Skill",
    pluginVersion: "0.1.0",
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
    pluginVersion: "0.4.0",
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
      "Orchestrates a whole agency's delivery, sized to the request. Triages each request first - trivial (one file, handed to the language specialist with no issue, branch or PR), small (one issue, one PR, one clade) or large (the full flow) - and on the large path takes a received issue, or opens one via opening-issues when work arrives without, then plans it, routes each concern to the build clade that owns it — deterministic route table first, a person when the table is inconclusive — delegates each layer to the frontend, backend or data builder or to the Python, TypeScript, Go or Rust specialist, runs the develop→review loop before each layer opens, stacks the layers, and escalates when the loop is exhausted. Use when a person or a round brings work to build, from one function to a change across clades; a person opens it as the session's role with /issue-tl. In round mode, opened with /round-tl from the Round issue the round's PM approved, it is the round's tech lead: one child session per approved issue, each running Athena in issue mode, unblocking them, watching trunk and infrastructure, and landing what Argos approved on green checks after the PM's acceptance. It orchestrates; it does not implement, review, fix, or set the route table's rules.",
    modelHint: "opus",
    tools:
      "Read, Write, Bash, Skill, Agent, mcp__ccd_session__start_session, mcp__ccd_session_mgmt__send_message, mcp__ccd_session_mgmt__archive_session",
    pluginVersion: "0.2.3",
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
    ],
    role: "devops-engineer",
    description:
      "The DevOps specialist for GitHub as a delivery platform across AWS, Google Cloud and Azure. Writes GitHub Actions workflows against this plugin's rules, reviews a change to .github/workflows or .github/actions for token scope, pinning, cloud credentials, script injection, privileged triggers, log exposure, deploy safety and timeouts, debugs a failed or flaky run from its logs, and plans how a service reaches an environment on a cloud by composing that cloud's plugin and the Terraform plugin. Use when the work is the pipeline between the code and a running service. It never deploys, applies or changes a forge or cloud setting itself.",
    modelHint: "opus",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.1.0",
    source: "engineering/devops/agents/helios.md",
  },
  {
    id: "ahrena-engineering-frontend:aglaia",
    name: "aglaia",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "frontend", label: "Frontend" }],
    role: "frontend-implementer",
    description:
      "Writes one code layer of an outside-in frontend build — the components, the state or the contract — test-first on its own branch against the approved wireframe, and hands back the branch with the red run and the green run. Use when Iris delegates a layer after the wireframe is approved, or when a single frontend layer has to be written red-first against an approved wireframe. It writes one layer and stops; it does not draw or approve the wireframe, plan the build, open or merge pull requests, review its own work, or touch backend or data code.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.0",
    source: "engineering/frontend/agents/aglaia.md",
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
      "Draws the wireframe for the first layer of an outside-in frontend build — every screen, every state, the flow between them — returns it for the design owner's approval, and once approved writes the end-to-end skeleton red against it on the layer's branch. Use when Iris delegates the wireframe layer, or when a user-facing behaviour needs an approved wireframe before any component is coded. It never approves its own wireframe, and it does not write components, state or contract code, plan the build, or open or merge pull requests.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.3.0",
    source: "engineering/frontend/agents/daedalus.md",
  },
  {
    id: "ahrena-engineering-frontend:iris",
    name: "iris",
    type: { id: "coordinator", label: "Coordinator" },
    specialties: [{ id: "frontend", label: "Frontend" }],
    role: "frontend-engineer",
    description:
      "Builds a frontend feature outside-in, as stacked layers in a fixed order — wireframe, components, state, contract — taking only the layers the change touches and naming why each other one is skipped, with the behaviour scenario leading and, whenever a screen changes, the wireframe approved before any code. Use when a user-facing feature needs building or extending, when a design has to be validated as the first layer before implementation, or when a frontend change should ship as a reviewed stack rather than one pull request. It orchestrates specialists and gates; it does not write the production code itself.",
    modelHint: "opus",
    tools: "Skill, Agent, Read, Grep, Glob, Bash",
    pluginVersion: "0.3.0",
    source: "engineering/frontend/agents/iris.md",
  },
  {
    id: "ahrena-engineering-gcp:hyperion",
    name: "hyperion",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "gcp", label: "Google Cloud" }],
    role: "gcp-architect",
    description:
      "The Google Cloud specialist. Designs a capability on Google Cloud (services, identities, network path, error contract, owner and budget), reviews a change that grants, exposes or provisions something there, and diagnoses a failing Google Cloud deployment, each against this plugin's rules and the vendor's public documentation. Use when the question is about Google Cloud itself rather than the application's code. It writes a design, findings or a diagnosis; it does not write the Terraform, publish a pull-request verdict, merge, or change a deployed project.",
    modelHint: "opus",
    tools: "Read, Grep, Glob, Bash, WebFetch, Skill",
    pluginVersion: "0.1.1",
    source: "engineering/gcp/agents/hyperion.md",
  },
  {
    id: "ahrena-engineering-go:ariadne",
    name: "ariadne",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "go", label: "Go" }],
    role: "go-specialist",
    description:
      "The Go specialist. Writes Go test-first against the plugin's rules, reviews a Go change against them, or diagnoses a Go defect to its cause and fixes it, on the branch the brief names. Use when a person or Athena has Go work that is not one layer of an Apollo, Iris or Clio build - a Go library, a CLI, a worker, a standalone fix or review - or wants a Go reading of a change. It does not plan builds, open or merge pull requests, or publish review verdicts.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.2.0",
    source: "engineering/go/agents/ariadne.md",
  },
  {
    id: "ahrena-engineering-python:pythia",
    name: "pythia",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "python", label: "Python" }],
    role: "python-engineer",
    description:
      "The Python specialist. Writes a Python change test-first against this plugin's rules and docs, diagnoses a Python defect from its failure to a fix and its siblings, or reads a Python diff for what a Python reader catches - one task per run, on the branch it is given. Use when a person or Athena has Python work that is not one layer of a backend build - a service, a job handler, a CLI, a library, a bug, a review - or wants the Python discipline applied by a specialist rather than through a skill. It does not plan multi-layer builds, open or merge pull requests, or publish a review verdict.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.2.0",
    source: "engineering/python/agents/pythia.md",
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
    pluginVersion: "0.2.2",
    source: "engineering/quality/agents/erodos.md",
  },
  {
    id: "ahrena-engineering-rust:talos",
    name: "talos",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "rust", label: "Rust" }],
    role: "rust-specialist",
    description:
      "The Rust specialist - writes Rust test-first against this plugin's rules, reviews a Rust diff into findings, or diagnoses a Rust defect to a reproduced cause and a fix. Use when a person or Athena has Rust work that is not one layer of an inside-out or outside-in build - a crate, a module, a tool, a review of Rust code, a panic or hang to explain. It does not plan builds, publish review verdicts, open or merge pull requests, or write other languages.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.2.0",
    source: "engineering/rust/agents/talos.md",
  },
  {
    id: "ahrena-engineering-security:janus",
    name: "janus",
    type: { id: "reviewer", label: "Reviewer" },
    specialties: [{ id: "security", label: "Security" }],
    role: "security-guardian",
    description:
      "Applies the six security review disciplines as a guardian inside the delivery flow - on a concern Athena routes to it for its security, and at the threshold before a layer's stacked pull request opens - so a secret, a supply-chain exposure, an untrusted-input sink, a broken access check, a leaked datum or upstream error, or a model made to misbehave is caught in the build loop rather than only at the end. Use when a change needs the security lens early, apart from the full engineering review. It applies the disciplines; it does not publish the pull-request verdict, land, fix, or route concerns.",
    modelHint: "opus",
    tools: "Read, Grep, Glob, Bash, WebFetch, Skill",
    pluginVersion: "0.2.1",
    source: "engineering/security/agents/janus.md",
  },
  {
    id: "ahrena-engineering-terraform:gaia",
    name: "gaia",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "terraform", label: "Terraform" }],
    role: "terraform-engineer",
    description:
      "The Terraform specialist. Writes Terraform and OpenTofu test-first against this plugin's rules, reviews a Terraform change for state, secrets, exposure, pinning, module boundaries and drift, and diagnoses a failed plan or apply or a drifted environment. Use when infrastructure as code has to be written, reviewed or debugged, by a person or by an agent that delegates to it. It never applies to an environment, and it does not decide a cloud's design, which belongs to that cloud's plugin.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.1.1",
    source: "engineering/terraform/agents/gaia.md",
  },
  {
    id: "ahrena-engineering-typescript:proteus",
    name: "proteus",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "typescript", label: "TypeScript" }],
    role: "typescript-specialist",
    description:
      "The TypeScript specialist - writes TypeScript test-first against the plugin's rules, diagnoses a TypeScript or Node defect to its cause, or reviews a TypeScript change and returns findings, choosing the plugin's skill for the task it is given. Use when a person or Athena has TypeScript work that is not one layer of a frontend, backend or data build - a fix, a module, a library, a diagnosis, a language review. It does not plan builds, open or merge pull requests, publish a review verdict, or take frontend design decisions.",
    modelHint: "sonnet",
    tools: "Skill, Read, Grep, Glob, Edit, Write, Bash",
    pluginVersion: "0.2.0",
    source: "engineering/typescript/agents/proteus.md",
  },
  {
    id: "ahrena-foundation:claudionor",
    name: "claudionor",
    type: { id: "executor", label: "Executor" },
    specialties: [{ id: "documents", label: "Documents" }],
    role: "artifact-author",
    description:
      "Authors and reviews the framework's own artifacts. Use when adding a rule, doc, skill, agent or command to a plugin, when an artifact needs the review a gate cannot give, when a judgment rule should have been a hook, or when porting content from another framework into this shape. Knows how Claude Code, Codex, Cursor and DeepSeek each discover, rank and load what it produces.",
    modelHint: "opus",
    tools: "Read, Write, Edit, Grep, Glob, Bash, Skill",
    pluginVersion: "0.2.2",
    source: "foundation/agents/claudionor.md",
  },
] as const;
/** The framework revisions a selection may name: this one, then the older ones that read as it. */
export const COMPATIBLE_FRAMEWORK_REVISIONS = [
  FRAMEWORK_REVISION,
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
export const FrameworkSpecialistSelection = Schema.Struct({
  id: Schema.Literals(FRAMEWORK_AGENTS.map((agent) => agent.id)),
  revision: CompatibleFrameworkRevision,
});
const LegacyFrameworkAgentSelection = Schema.Struct({
  id: Schema.Literals([
    ...FRAMEWORK_AGENTS.map((agent) => agent.id),
    "ahrena-engineering-delivery:hermes",
  ]),
  revision: Schema.Literal("2cd767a91e23f6384ee072d19eed7ee246b77fcc"),
}).pipe(
  Schema.decodeTo(
    Schema.toType(FrameworkSpecialistSelection),
    SchemaTransformation.transform({
      decode: (selection): typeof FrameworkSpecialistSelection.Type => ({
        id:
          selection.id === "ahrena-engineering-delivery:hermes"
            ? ("ahrena-engineering-development:athena" as const)
            : selection.id,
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
export const FrameworkAgentSelection = Schema.Union([
  Schema.Struct({
    id: Schema.Literal(AHRENA_AUTO_ID),
    revision: CompatibleFrameworkRevision,
  }),
  FrameworkSpecialistSelection,
  LegacyFrameworkAgentSelection,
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
