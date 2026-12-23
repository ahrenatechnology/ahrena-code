// The layers a development flow builds, the order the framework gives them, and who owns each.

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

type Clade = keyof typeof ORDER;
export type LayerKind = (typeof ORDER)[Clade][number];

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

const cladeOf = (layer: LayerKind): Clade => {
  if (FRONTEND.some((kind) => kind === layer)) return "frontend";
  if (BACKEND.some((kind) => kind === layer)) return "backend";
  if (DATA.some((kind) => kind === layer)) return "data";
  return layer as Exclude<Clade, "frontend" | "backend" | "data">;
};

const BUILDERS: Readonly<Record<Clade, string>> = {
  frontend: "ahrena-engineering-frontend:aglaia",
  backend: "ahrena-engineering-backend:hephaestus",
  data: "ahrena-engineering-data:mnemosyne",
  python: "ahrena-engineering-python:pythia",
  typescript: "ahrena-engineering-typescript:proteus",
  go: "ahrena-engineering-go:ariadne",
  rust: "ahrena-engineering-rust:talos",
};

export const builderOf = (layer: LayerKind): string =>
  layer === "wireframe" ? "ahrena-engineering-frontend:daedalus" : BUILDERS[cladeOf(layer)];

export const isFrontend = (layer: LayerKind): boolean => cladeOf(layer) === "frontend";

/**
 * The same layers with each clade's own in the framework's order. Where one clade's layers sit
 * among another's stays as given: that order is the change's own.
 */
export const inFrameworkOrder = <L extends { readonly layer: LayerKind }>(
  layers: ReadonlyArray<L>,
): ReadonlyArray<L> =>
  layers.map((layer, at) => {
    const clade = cladeOf(layer.layer);
    const order: ReadonlyArray<LayerKind> = ORDER[clade];
    const ofClade = (other: L) => cladeOf(other.layer) === clade;
    const nth = layers.slice(0, at).filter(ofClade).length;
    const sorted = layers
      .filter(ofClade)
      .toSorted((left, right) => order.indexOf(left.layer) - order.indexOf(right.layer));
    return sorted[nth] ?? layer;
  });
