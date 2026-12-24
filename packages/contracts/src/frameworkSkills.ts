import type { AgentFacet } from "./agentCatalog.ts";

/**
 * The one table of the skills the pinned framework ships: by plugin, with the specialty its
 * skills carry. A test holds it to the bundled framework.
 */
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
    skills: ["provisioning-the-code-graph", "querying-the-code-graph", "reading-the-component-map"],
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
      "detecting-contract-breaks",
      "landing-approved-changes",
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

export const FRAMEWORK_SKILLS: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly specialty: AgentFacet;
}> = PLUGIN_SKILLS.flatMap(({ plugin, directory, specialty, skills }) =>
  skills.map((name) => ({
    id: `${plugin}:${name}`,
    name,
    source: `${directory}/skills/${name}/SKILL.md`,
    specialty,
  })),
);
