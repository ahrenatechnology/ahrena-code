// The layers a development flow builds, the order the framework gives them, and who owns each.
import type { FRAMEWORK_AGENTS } from "@t3tools/contracts";

const ORDER = {
  frontend: ["wireframe", "components", "state", "contract"],
  backend: ["domain", "use-cases", "oltp", "api"],
  data: ["schema", "medallion", "expectations", "marts"],
  // Work that is no layer of a build goes to its language's specialist.
  python: ["python"],
  typescript: ["typescript"],
  go: ["go"],
  rust: ["rust"],
} as const;

type Group = keyof typeof ORDER;
export type LayerKind = (typeof ORDER)[Group][number];

export const FRONTEND = ORDER.frontend;
export const BACKEND = ORDER.backend;
export const DATA = ORDER.data;
export const LAYER_KINDS = [
  ...FRONTEND,
  ...BACKEND,
  ...DATA,
  "python",
  "typescript",
  "go",
  "rust",
] as const satisfies ReadonlyArray<LayerKind>;

const groupOf = (layer: LayerKind): Group => {
  if (FRONTEND.some((kind) => kind === layer)) return "frontend";
  if (BACKEND.some((kind) => kind === layer)) return "backend";
  if (DATA.some((kind) => kind === layer)) return "data";
  return layer as Exclude<Group, "frontend" | "backend" | "data">;
};

/** Who owns a layer. `oltp` is ordered among the backend's layers and owned by the database. */
export type Clade = "frontend" | "backend" | "database" | "data";

export const cladeOf = (layer: LayerKind): Clade => {
  if (layer === "oltp") return "database";
  const group = groupOf(layer);
  return group === "frontend" || group === "data" ? group : "backend";
};

const PYTHON = "ahrena-engineering-python:writing-python";
const TYPESCRIPT = "ahrena-engineering-typescript:writing-typescript";
const GO = "ahrena-engineering-go:writing-go";
const RUST = "ahrena-engineering-rust:writing-rust";
const APOLLO = "ahrena-engineering-backend:apollo";
const IRIS = "ahrena-engineering-frontend:iris";
const CLIO = "ahrena-engineering-data:clio";
const INSIDE_OUT = "ahrena-engineering-backend:building-backend-inside-out";
const OUTSIDE_IN = "ahrena-engineering-frontend:building-frontend-outside-in";
const CONTRACT_FIRST = "ahrena-engineering-data:building-data-contract-first";

type AgentId = (typeof FRAMEWORK_AGENTS)[number]["id"];

const BUILD: Readonly<Record<LayerKind, { readonly agent: AgentId; readonly skill: string }>> = {
  wireframe: {
    agent: "ahrena-engineering-frontend:daedalus",
    skill: "ahrena-engineering-frontend:designing-wireframes",
  },
  components: { agent: IRIS, skill: OUTSIDE_IN },
  state: { agent: IRIS, skill: OUTSIDE_IN },
  contract: { agent: IRIS, skill: OUTSIDE_IN },
  domain: { agent: APOLLO, skill: INSIDE_OUT },
  "use-cases": { agent: APOLLO, skill: INSIDE_OUT },
  oltp: {
    agent: "ahrena-engineering-database:chronos",
    skill: "ahrena-engineering-database:designing-persistence",
  },
  api: { agent: APOLLO, skill: INSIDE_OUT },
  schema: { agent: CLIO, skill: CONTRACT_FIRST },
  medallion: { agent: CLIO, skill: CONTRACT_FIRST },
  expectations: { agent: CLIO, skill: CONTRACT_FIRST },
  marts: { agent: CLIO, skill: CONTRACT_FIRST },
  python: { agent: APOLLO, skill: PYTHON },
  typescript: { agent: APOLLO, skill: TYPESCRIPT },
  go: { agent: APOLLO, skill: GO },
  rust: { agent: APOLLO, skill: RUST },
};

export const builderOf = (layer: LayerKind): AgentId => BUILD[layer].agent;

export const buildSkillOf = (layer: LayerKind): string => BUILD[layer].skill;

export const isFrontend = (layer: LayerKind): boolean => cladeOf(layer) === "frontend";

const LANGUAGES = [
  [TYPESCRIPT, /\.([cm]?[jt]s|[jt]sx)$/],
  [PYTHON, /\.pyi?$/],
  [GO, /\.go$/],
  [RUST, /\.rs$/],
] as const;

/** The writing skills the touched files call for, each once and always in the same order. */
export const languageSkillsOf = (files: ReadonlyArray<string>): ReadonlyArray<string> =>
  LANGUAGES.filter(([, extension]) => files.some((file) => extension.test(file))).map(
    ([skill]) => skill,
  );

export type PlanCheck =
  | { readonly accepted: true; readonly clade: Clade }
  /** `reason` is in Brazilian Portuguese: a person may read it. */
  | { readonly accepted: false; readonly reason: string };

/** A planned unit is one clade's work and says how to tell it is done. */
export const checkPlannedUnit = (unit: {
  readonly layers: ReadonlyArray<LayerKind>;
  readonly verification: string;
}): PlanCheck => {
  const clades = [...new Set(unit.layers.map(cladeOf))].toSorted();
  const [clade] = clades;
  if (clade === undefined) return { accepted: false, reason: "A unidade não tem camada." };
  if (clades.length > 1) {
    return { accepted: false, reason: `A unidade mistura clados: ${clades.join(", ")}.` };
  }
  if (unit.verification.trim() === "") {
    return { accepted: false, reason: "A unidade não diz como verificar que terminou." };
  }
  return { accepted: true, clade };
};

/**
 * The same layers with each clade's own in the framework's order. Where one clade's layers sit
 * among another's stays as given: that order is the change's own.
 */
export const inFrameworkOrder = <L extends { readonly layer: LayerKind }>(
  layers: ReadonlyArray<L>,
): ReadonlyArray<L> =>
  layers.map((layer, at) => {
    const clade = groupOf(layer.layer);
    const order: ReadonlyArray<LayerKind> = ORDER[clade];
    const ofClade = (other: L) => groupOf(other.layer) === clade;
    const nth = layers.slice(0, at).filter(ofClade).length;
    const sorted = layers
      .filter(ofClade)
      .toSorted((left, right) => order.indexOf(left.layer) - order.indexOf(right.layer));
    return sorted[nth] ?? layer;
  });
