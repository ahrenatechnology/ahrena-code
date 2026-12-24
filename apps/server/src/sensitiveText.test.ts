import { assert, describe, it } from "@effect/vitest";

import { containsCpf } from "./sensitiveText.ts";

describe("CPF detection", () => {
  // Synthetic numbers whose check digits are valid.
  const punctuated = ["529.982", "247-25"].join(".");
  const bare = ["529982", "24725"].join("");

  it("#690/AC-2 detects a CPF with or without punctuation", () => {
    for (const text of [punctuated, bare, `cpf=${bare}&x=1`, `/clientes/${punctuated}/`])
      assert.isTrue(containsCpf(text), text);
  });

  it("#690/AC-2 leaves a number whose check digits do not match", () => {
    for (const text of [
      "12345678901",
      "52998224724",
      "11111111111",
      `1${bare}`,
      `${bare}3`,
      "order 2026-12-24",
    ])
      assert.isFalse(containsCpf(text), text);
  });
});
