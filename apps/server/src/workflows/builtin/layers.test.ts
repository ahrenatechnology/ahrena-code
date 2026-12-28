import { assert, it } from "@effect/vitest";
import { FRAMEWORK_AGENTS } from "@t3tools/contracts";

import { unpack } from "../../ahrena/frameworkRuntime.ts";
import {
  BACKEND,
  builderOf,
  buildSkillOf,
  checkPlannedUnit,
  cladeOf,
  DATA,
  FRONTEND,
  LAYER_KINDS,
  type LayerKind,
  languageSkillsOf,
} from "./layers.ts";

const APOLLO = "ahrena-engineering-backend:apollo";
const CHRONOS = "ahrena-engineering-database:chronos";
const DAEDALUS = "ahrena-engineering-frontend:daedalus";
const IRIS = "ahrena-engineering-frontend:iris";
const CLIO = "ahrena-engineering-data:clio";
const INSIDE_OUT = "ahrena-engineering-backend:building-backend-inside-out";
const OUTSIDE_IN = "ahrena-engineering-frontend:building-frontend-outside-in";
const CONTRACT_FIRST = "ahrena-engineering-data:building-data-contract-first";
const PYTHON = "ahrena-engineering-python:writing-python";
const TYPESCRIPT = "ahrena-engineering-typescript:writing-typescript";
const GO = "ahrena-engineering-go:writing-go";
const RUST = "ahrena-engineering-rust:writing-rust";

const EXPECTED = {
  wireframe: ["frontend", DAEDALUS, "ahrena-engineering-frontend:designing-wireframes"],
  components: ["frontend", IRIS, OUTSIDE_IN],
  state: ["frontend", IRIS, OUTSIDE_IN],
  contract: ["frontend", IRIS, OUTSIDE_IN],
  domain: ["backend", APOLLO, INSIDE_OUT],
  "use-cases": ["backend", APOLLO, INSIDE_OUT],
  oltp: ["database", CHRONOS, "ahrena-engineering-database:designing-persistence"],
  api: ["backend", APOLLO, INSIDE_OUT],
  schema: ["data", CLIO, CONTRACT_FIRST],
  medallion: ["data", CLIO, CONTRACT_FIRST],
  expectations: ["data", CLIO, CONTRACT_FIRST],
  marts: ["data", CLIO, CONTRACT_FIRST],
  python: ["backend", APOLLO, PYTHON],
  typescript: ["backend", APOLLO, TYPESCRIPT],
  go: ["backend", APOLLO, GO],
  rust: ["backend", APOLLO, RUST],
} satisfies Record<LayerKind, readonly [string, string, string]>;

it("#704/AC-2 each layer kind has its clade, its builder and its build skill", () => {
  const actual = LAYER_KINDS.map((kind) => [
    kind,
    [cladeOf(kind), builderOf(kind), buildSkillOf(kind)],
  ]);
  assert.deepStrictEqual(Object.fromEntries(actual), EXPECTED);
  const catalog = new Set<string>(FRAMEWORK_AGENTS.map((agent) => agent.id));
  assert.deepStrictEqual(
    LAYER_KINDS.map(builderOf).filter((id) => !catalog.has(id)),
    [],
  );
});

it("#704/AC-3 a unit of one clade with a verification is accepted", () => {
  assert.deepStrictEqual(
    checkPlannedUnit({ layers: ["domain", "api", "python"], verification: "vp test run" }),
    { accepted: true, clade: "backend" },
  );
});

it("#704/AC-3 a unit that mixes clades is rejected, naming them", () => {
  for (const [layers, clades] of [
    [["api", "components"], "backend, frontend"],
    [["domain", "oltp"], "backend, database"],
  ] as const) {
    const checked = checkPlannedUnit({ layers, verification: "vp test run" });
    assert.isFalse(checked.accepted);
    assert.include(checked.accepted ? "" : checked.reason, clades);
  }
});

it("#704/AC-3 a unit with no verification, or no layer, is rejected", () => {
  assert.deepStrictEqual(checkPlannedUnit({ layers: ["api"], verification: " \n" }), {
    accepted: false,
    reason: "A unidade não diz como verificar que terminou.",
  });
  assert.deepStrictEqual(checkPlannedUnit({ layers: [], verification: "vp test run" }), {
    accepted: false,
    reason: "A unidade não tem camada.",
  });
});

it("#704/AC-4 language skills come from the touched files' extensions, once each", () => {
  assert.deepStrictEqual(
    languageSkillsOf([
      "lib.rs",
      "src/b.py",
      "types.pyi",
      "main.go",
      ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map((ext) => `src/a.${ext}`),
    ]),
    [TYPESCRIPT, PYTHON, GO, RUST],
  );
  assert.deepStrictEqual(languageSkillsOf(["README.md", "Makefile", "py", "a.json"]), []);
});

it("#704/AC-6 the layer order follows the framework's build skills", () => {
  const files = unpack();
  const layersOf = (skill: string) =>
    [...(files[`${skill}/SKILL.md`] ?? "").matchAll(/^## \d+\. Layer \w+ — the (.+)$/gm)].map(
      (heading) => heading[1]!.trim().toLowerCase().replaceAll(" ", "-"),
    );
  assert.deepStrictEqual(layersOf("engineering/backend/skills/building-backend-inside-out"), [
    ...BACKEND,
  ]);
  assert.deepStrictEqual(layersOf("engineering/frontend/skills/building-frontend-outside-in"), [
    ...FRONTEND,
  ]);
  assert.deepStrictEqual(layersOf("engineering/data/skills/building-data-contract-first"), [
    ...DATA,
  ]);
});
