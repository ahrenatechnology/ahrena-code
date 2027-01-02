import type { AgentFacet } from "./agentCatalog.ts";
import { FRAMEWORK_AGENTS } from "./frameworkAgents.ts";

const PLUGIN_SKILLS = [
  {
    plugin: "ahrena-contributing",
    directory: "contributing",
    specialty: { id: "delivery", label: "Delivery" },
    skills: [
      "installing-issue-forms",
      "opening-issues",
      "planning-changes",
      "running-the-quality-gate",
      "stacking-pull-requests",
      "writing-acceptance-criteria",
      "writing-decision-records",
    ],
  },
  {
    plugin: "ahrena-costs",
    directory: "costs",
    specialty: { id: "delivery", label: "Delivery" },
    skills: ["reporting-issue-costs"],
  },
  {
    plugin: "ahrena-engineering-aws",
    directory: "engineering/aws",
    specialty: { id: "aws", label: "AWS" },
    skills: ["designing-on-aws", "diagnosing-aws-deployments", "reviewing-aws"],
  },
  {
    plugin: "ahrena-engineering-azure",
    directory: "engineering/azure",
    specialty: { id: "azure", label: "Azure" },
    skills: ["designing-on-azure", "diagnosing-azure-deployments", "reviewing-azure"],
  },
  {
    plugin: "ahrena-engineering-backend",
    directory: "engineering/backend",
    specialty: { id: "backend", label: "Backend" },
    skills: ["building-backend-inside-out", "driving-with-tdd", "specifying-with-bdd"],
  },
  {
    plugin: "ahrena-engineering-data",
    directory: "engineering/data",
    specialty: { id: "data", label: "Data" },
    skills: ["building-data-contract-first", "modeling-data-contracts", "testing-data"],
  },
  {
    plugin: "ahrena-engineering-database",
    directory: "engineering/database",
    specialty: { id: "database", label: "Database" },
    skills: ["designing-persistence", "diagnosing-database", "reviewing-persistence"],
  },
  {
    plugin: "ahrena-engineering-delivery",
    directory: "engineering/delivery",
    specialty: { id: "delivery", label: "Delivery" },
    skills: [
      "closing-the-round",
      "dispatching-sessions",
      "measuring-cycle-time",
      "opening-the-round",
      "renewing-a-coordinator",
    ],
  },
  {
    plugin: "ahrena-engineering-development",
    directory: "engineering/development",
    specialty: { id: "engineering", label: "Engineering" },
    skills: ["installing-the-agency", "orchestrating-development", "routing-concern"],
  },
  {
    plugin: "ahrena-engineering-devops",
    directory: "engineering/devops",
    specialty: { id: "devops", label: "DevOps" },
    skills: [
      "cutting-releases",
      "debugging-pipelines",
      "planning-deployments",
      "reviewing-pipelines",
      "writing-pipelines",
    ],
  },
  {
    plugin: "ahrena-engineering-frontend",
    directory: "engineering/frontend",
    specialty: { id: "frontend", label: "Frontend" },
    skills: ["building-frontend-outside-in", "designing-wireframes", "testing-frontend"],
  },
  {
    plugin: "ahrena-engineering-fundamentals",
    directory: "engineering/fundamentals",
    specialty: { id: "engineering", label: "Engineering" },
    skills: [
      "checking-intent-drift",
      "designing-out-mistakes",
      "proving-before-done",
      "provisioning-the-code-graph",
      "querying-the-code-graph",
      "reading-the-component-map",
      "triaging-ci-failures",
    ],
  },
  {
    plugin: "ahrena-engineering-gcp",
    directory: "engineering/gcp",
    specialty: { id: "gcp", label: "Google Cloud" },
    skills: ["designing-on-gcp", "diagnosing-gcp-deployments", "reviewing-gcp"],
  },
  {
    plugin: "ahrena-engineering-go",
    directory: "engineering/go",
    specialty: { id: "go", label: "Go" },
    skills: ["debugging-go", "reviewing-go", "writing-go"],
  },
  {
    plugin: "ahrena-engineering-llm-systems",
    directory: "engineering/llm-systems",
    specialty: { id: "llm-systems", label: "LLM systems" },
    skills: [
      "debugging-llm-systems",
      "designing-llm-systems",
      "reviewing-llm-systems",
      "writing-llm-systems",
    ],
  },
  {
    plugin: "ahrena-engineering-observability",
    directory: "engineering/observability",
    specialty: { id: "devops", label: "DevOps" },
    skills: ["reviewing-observability"],
  },
  {
    plugin: "ahrena-engineering-python",
    directory: "engineering/python",
    specialty: { id: "python", label: "Python" },
    skills: ["debugging-python", "reviewing-python", "writing-python"],
  },
  {
    plugin: "ahrena-engineering-quality",
    directory: "engineering/quality",
    specialty: { id: "quality", label: "Quality" },
    skills: [
      "applying-fixes",
      "auditing-test-gaps",
      "detecting-contract-breaks",
      "landing-approved-changes",
      "leaving-the-machine-in-order",
      "publishing-review-verdicts",
      "refactoring-safely",
      "reviewing-diffs",
      "reviewing-prompts",
    ],
  },
  {
    plugin: "ahrena-engineering-reliability",
    directory: "engineering/reliability",
    specialty: { id: "devops", label: "DevOps" },
    skills: ["reviewing-reliability"],
  },
  {
    plugin: "ahrena-engineering-rust",
    directory: "engineering/rust",
    specialty: { id: "rust", label: "Rust" },
    skills: ["debugging-rust", "reviewing-rust", "writing-rust"],
  },
  {
    plugin: "ahrena-engineering-security",
    directory: "engineering/security",
    specialty: { id: "security", label: "Security" },
    skills: [
      "reviewing-access",
      "reviewing-model-use",
      "reviewing-secrets",
      "reviewing-sensitive-data",
      "reviewing-supply-chain",
      "reviewing-untrusted-input",
    ],
  },
  {
    plugin: "ahrena-engineering-terraform",
    directory: "engineering/terraform",
    specialty: { id: "terraform", label: "Terraform" },
    skills: ["debugging-terraform", "reviewing-terraform", "writing-terraform"],
  },
  {
    plugin: "ahrena-engineering-typescript",
    directory: "engineering/typescript",
    specialty: { id: "typescript", label: "TypeScript" },
    skills: ["debugging-typescript", "reviewing-typescript", "writing-typescript"],
  },
  {
    plugin: "ahrena-foundation",
    directory: "foundation",
    specialty: { id: "documents", label: "Documents" },
    skills: [
      "configuring-github-capabilities",
      "creating-artifacts",
      "reviewing-artifacts",
      "rewriting-ai-prose",
      "writing-hooks",
      "writing-system-prompts",
    ],
  },
] as const;

type FrameworkAgentId = (typeof FRAMEWORK_AGENTS)[number]["id"];

export interface SkillLoad<T> {
  readonly always: ReadonlyArray<T>;
  readonly byWork: ReadonlyArray<T>;
}

// Skills each agent loads at its start ("Before you start") or only when the work calls for
// them, as its definition at FRAMEWORK_REVISION names them; catalog order.
export const FRAMEWORK_AGENT_SKILLS: Record<FrameworkAgentId, SkillLoad<string>> = {
  "ahrena-engineering-backend:apollo": {
    always: [
      "ahrena-engineering-backend:building-backend-inside-out",
      "ahrena-engineering-backend:driving-with-tdd",
      "ahrena-engineering-backend:specifying-with-bdd",
      "ahrena-engineering-fundamentals:querying-the-code-graph",
      "ahrena-engineering-fundamentals:reading-the-component-map",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-fundamentals:triaging-ci-failures",
      "ahrena-engineering-go:debugging-go",
      "ahrena-engineering-go:reviewing-go",
      "ahrena-engineering-go:writing-go",
      "ahrena-engineering-python:debugging-python",
      "ahrena-engineering-python:reviewing-python",
      "ahrena-engineering-python:writing-python",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
      "ahrena-engineering-rust:debugging-rust",
      "ahrena-engineering-rust:reviewing-rust",
      "ahrena-engineering-rust:writing-rust",
      "ahrena-engineering-terraform:debugging-terraform",
      "ahrena-engineering-terraform:reviewing-terraform",
      "ahrena-engineering-terraform:writing-terraform",
      "ahrena-engineering-typescript:debugging-typescript",
      "ahrena-engineering-typescript:reviewing-typescript",
      "ahrena-engineering-typescript:writing-typescript",
    ],
  },
  "ahrena-engineering-code-review:argos": {
    always: [
      "ahrena-engineering-quality:detecting-contract-breaks",
      "ahrena-engineering-quality:landing-approved-changes",
      "ahrena-engineering-quality:publishing-review-verdicts",
      "ahrena-engineering-quality:reviewing-diffs",
      "ahrena-engineering-quality:reviewing-prompts",
      "ahrena-foundation:reviewing-artifacts",
    ],
    byWork: ["ahrena-engineering-fundamentals:proving-before-done"],
  },
  "ahrena-engineering-data:clio": {
    always: [
      "ahrena-engineering-data:building-data-contract-first",
      "ahrena-engineering-data:modeling-data-contracts",
      "ahrena-engineering-data:testing-data",
      "ahrena-engineering-fundamentals:querying-the-code-graph",
      "ahrena-engineering-fundamentals:reading-the-component-map",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-fundamentals:triaging-ci-failures",
      "ahrena-engineering-go:reviewing-go",
      "ahrena-engineering-go:writing-go",
      "ahrena-engineering-python:reviewing-python",
      "ahrena-engineering-python:writing-python",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
      "ahrena-engineering-rust:reviewing-rust",
      "ahrena-engineering-rust:writing-rust",
      "ahrena-engineering-terraform:reviewing-terraform",
      "ahrena-engineering-terraform:writing-terraform",
      "ahrena-engineering-typescript:reviewing-typescript",
      "ahrena-engineering-typescript:writing-typescript",
    ],
  },
  "ahrena-engineering-data:mnemosyne": {
    always: [
      "ahrena-engineering-fundamentals:querying-the-code-graph",
      "ahrena-engineering-fundamentals:reading-the-component-map",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-fundamentals:triaging-ci-failures",
      "ahrena-engineering-go:reviewing-go",
      "ahrena-engineering-go:writing-go",
      "ahrena-engineering-python:reviewing-python",
      "ahrena-engineering-python:writing-python",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
      "ahrena-engineering-rust:reviewing-rust",
      "ahrena-engineering-rust:writing-rust",
      "ahrena-engineering-terraform:reviewing-terraform",
      "ahrena-engineering-terraform:writing-terraform",
      "ahrena-engineering-typescript:reviewing-typescript",
      "ahrena-engineering-typescript:writing-typescript",
    ],
  },
  "ahrena-engineering-database:chronos": {
    always: [
      "ahrena-contributing:writing-decision-records",
      "ahrena-engineering-database:designing-persistence",
      "ahrena-engineering-database:diagnosing-database",
      "ahrena-engineering-database:reviewing-persistence",
      "ahrena-engineering-fundamentals:reading-the-component-map",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-fundamentals:triaging-ci-failures",
      "ahrena-engineering-go:reviewing-go",
      "ahrena-engineering-go:writing-go",
      "ahrena-engineering-python:reviewing-python",
      "ahrena-engineering-python:writing-python",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
      "ahrena-engineering-rust:reviewing-rust",
      "ahrena-engineering-rust:writing-rust",
      "ahrena-engineering-terraform:reviewing-terraform",
      "ahrena-engineering-terraform:writing-terraform",
      "ahrena-engineering-typescript:reviewing-typescript",
      "ahrena-engineering-typescript:writing-typescript",
    ],
  },
  "ahrena-engineering-delivery:themis": {
    always: [
      "ahrena-contributing:opening-issues",
      "ahrena-engineering-delivery:closing-the-round",
      "ahrena-engineering-delivery:opening-the-round",
      "ahrena-engineering-delivery:renewing-a-coordinator",
    ],
    byWork: ["ahrena-engineering-fundamentals:proving-before-done"],
  },
  "ahrena-engineering-development:athena": {
    always: [
      "ahrena-contributing:opening-issues",
      "ahrena-contributing:planning-changes",
      "ahrena-contributing:stacking-pull-requests",
      "ahrena-engineering-delivery:dispatching-sessions",
      "ahrena-engineering-delivery:renewing-a-coordinator",
      "ahrena-engineering-development:orchestrating-development",
      "ahrena-engineering-development:routing-concern",
      "ahrena-engineering-fundamentals:querying-the-code-graph",
      "ahrena-engineering-fundamentals:reading-the-component-map",
      "ahrena-engineering-quality:landing-approved-changes",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
    ],
  },
  "ahrena-engineering-devops:helios": {
    always: [],
    byWork: [
      "ahrena-engineering-aws:designing-on-aws",
      "ahrena-engineering-aws:diagnosing-aws-deployments",
      "ahrena-engineering-aws:reviewing-aws",
      "ahrena-engineering-azure:designing-on-azure",
      "ahrena-engineering-azure:diagnosing-azure-deployments",
      "ahrena-engineering-azure:reviewing-azure",
      "ahrena-engineering-devops:cutting-releases",
      "ahrena-engineering-devops:debugging-pipelines",
      "ahrena-engineering-devops:planning-deployments",
      "ahrena-engineering-devops:reviewing-pipelines",
      "ahrena-engineering-devops:writing-pipelines",
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-fundamentals:triaging-ci-failures",
      "ahrena-engineering-gcp:designing-on-gcp",
      "ahrena-engineering-gcp:diagnosing-gcp-deployments",
      "ahrena-engineering-gcp:reviewing-gcp",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
      "ahrena-engineering-terraform:debugging-terraform",
      "ahrena-engineering-terraform:reviewing-terraform",
      "ahrena-engineering-terraform:writing-terraform",
    ],
  },
  "ahrena-engineering-frontend:daedalus": {
    always: [
      "ahrena-engineering-frontend:designing-wireframes",
      "ahrena-engineering-frontend:testing-frontend",
      "ahrena-engineering-fundamentals:reading-the-component-map",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-fundamentals:triaging-ci-failures",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
    ],
  },
  "ahrena-engineering-frontend:iris": {
    always: [
      "ahrena-engineering-frontend:building-frontend-outside-in",
      "ahrena-engineering-frontend:testing-frontend",
      "ahrena-engineering-fundamentals:querying-the-code-graph",
      "ahrena-engineering-fundamentals:reading-the-component-map",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-fundamentals:triaging-ci-failures",
      "ahrena-engineering-go:reviewing-go",
      "ahrena-engineering-go:writing-go",
      "ahrena-engineering-python:reviewing-python",
      "ahrena-engineering-python:writing-python",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
      "ahrena-engineering-rust:reviewing-rust",
      "ahrena-engineering-rust:writing-rust",
      "ahrena-engineering-terraform:reviewing-terraform",
      "ahrena-engineering-terraform:writing-terraform",
      "ahrena-engineering-typescript:reviewing-typescript",
      "ahrena-engineering-typescript:writing-typescript",
    ],
  },
  "ahrena-engineering-quality:erodos": {
    always: ["ahrena-engineering-quality:applying-fixes"],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-go:writing-go",
      "ahrena-engineering-python:writing-python",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
      "ahrena-engineering-rust:writing-rust",
      "ahrena-engineering-terraform:writing-terraform",
      "ahrena-engineering-typescript:writing-typescript",
    ],
  },
  "ahrena-engineering-security:janus": {
    always: [
      "ahrena-engineering-fundamentals:reading-the-component-map",
      "ahrena-engineering-security:reviewing-access",
      "ahrena-engineering-security:reviewing-model-use",
      "ahrena-engineering-security:reviewing-secrets",
      "ahrena-engineering-security:reviewing-sensitive-data",
      "ahrena-engineering-security:reviewing-supply-chain",
      "ahrena-engineering-security:reviewing-untrusted-input",
    ],
    byWork: [],
  },
  "ahrena-foundation:claudionor": {
    always: [
      "ahrena-engineering-llm-systems:debugging-llm-systems",
      "ahrena-engineering-llm-systems:designing-llm-systems",
      "ahrena-engineering-llm-systems:reviewing-llm-systems",
      "ahrena-engineering-llm-systems:writing-llm-systems",
      "ahrena-engineering-security:reviewing-model-use",
      "ahrena-foundation:creating-artifacts",
      "ahrena-foundation:reviewing-artifacts",
      "ahrena-foundation:writing-hooks",
      "ahrena-foundation:writing-system-prompts",
    ],
    byWork: [
      "ahrena-engineering-fundamentals:proving-before-done",
      "ahrena-engineering-quality:leaving-the-machine-in-order",
    ],
  },
};

const loadersOf = (id: string): SkillLoad<FrameworkAgentId> => ({
  always: FRAMEWORK_AGENTS.filter((agent) =>
    FRAMEWORK_AGENT_SKILLS[agent.id].always.includes(id),
  ).map((agent) => agent.id),
  byWork: FRAMEWORK_AGENTS.filter((agent) =>
    FRAMEWORK_AGENT_SKILLS[agent.id].byWork.includes(id),
  ).map((agent) => agent.id),
});

export const FRAMEWORK_SKILLS: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly specialty: AgentFacet;
  readonly loadedBy: SkillLoad<FrameworkAgentId>;
}> = PLUGIN_SKILLS.flatMap(({ plugin, directory, specialty, skills }) =>
  skills.map((name) => ({
    id: `${plugin}:${name}`,
    name,
    source: `${directory}/skills/${name}/SKILL.md`,
    specialty,
    loadedBy: loadersOf(`${plugin}:${name}`),
  })),
);
