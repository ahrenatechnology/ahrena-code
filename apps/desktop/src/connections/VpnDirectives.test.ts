// oxlint-disable effecttsgo/node-builtin-import -- the fixture is read synchronously at module load
import * as NodeFS from "node:fs";
import { assert, describe, it } from "@effect/vitest";

import {
  ALLOWED_DIRECTIVES,
  FILE_ARGUMENT_DIRECTIVES,
  OPAQUE_BLOCKS,
  PROGRAM_DIRECTIVES,
  SERVER_DIRECTIVES,
} from "./VpnDirectives.ts";

const source = NodeFS.readFileSync(
  new URL("../../../../native/vpn-helper/src/sanitizer.rs", import.meta.url),
  "utf8",
);

/** The quoted names of `const <name>: &[&str] = &[ ... ];` in the helper. */
const rustList = (name: string): ReadonlySet<string> => {
  const start = source.indexOf(`const ${name}: &[&str] = &[`);
  assert.isAbove(start, -1, `${name} is in sanitizer.rs`);
  const body = source.slice(start, source.indexOf("];", start));
  return new Set(
    body
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .flatMap((line) => [...line.matchAll(/"([^"]+)"/g)].map((match) => match[1]!)),
  );
};

describe("directive lists", () => {
  it("#443/AC-1 match the helper's allowlist, file directives, server directives and inline blocks", () => {
    assert.sameMembers([...ALLOWED_DIRECTIVES], [...rustList("ALLOWED_DIRECTIVES")]);
    assert.sameMembers([...FILE_ARGUMENT_DIRECTIVES], [...rustList("FILE_ARGUMENT_DIRECTIVES")]);
    assert.sameMembers([...SERVER_DIRECTIVES], [...rustList("SERVER_DIRECTIVES")]);
    assert.sameMembers([...OPAQUE_BLOCKS], [...rustList("OPAQUE_BLOCKS")]);
  });

  it("#443/AC-1 keep every program directive off the allowlist", () => {
    assert.isAbove(PROGRAM_DIRECTIVES.size, 10);
    for (const name of PROGRAM_DIRECTIVES) assert.isFalse(ALLOWED_DIRECTIVES.has(name), name);
  });
});
