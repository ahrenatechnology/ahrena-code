import { assert, it } from "@effect/vitest";

import { buildGraph } from "./graphs.ts";
import { BACKEND, DATA, FRONTEND } from "./layers.ts";

it("#656/AC-2 each build flow draws only the steps its own layers can take", () => {
  const drawn = (name: string, kinds: Parameters<typeof buildGraph>[1]) => {
    const steps = new Set(buildGraph(name, kinds).nodes.map((node) => node.name ?? node.pattern));
    return ["no-wireframe", "{}/persistence", "{}/approval"].map((step) => steps.has(step));
  };
  assert.deepStrictEqual(drawn("build-frontend", FRONTEND), [true, false, true]);
  assert.deepStrictEqual(drawn("build-backend", BACKEND), [false, false, false]);
  assert.deepStrictEqual(drawn("build-data", DATA), [false, false, false]);
});
