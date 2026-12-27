import { expect, it } from "vite-plus/test";

import { canonicalizeJson } from "./canonicalDigest.ts";

it("#844/AC-2 writes equal inputs the same, whatever order their keys come in", () => {
  expect(canonicalizeJson([{ b: [1, null], a: "x", c: undefined }])).toBe(
    '[{"a":"x","b":[1,null]}]',
  );
});
