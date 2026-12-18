import { describe, expect, it } from "vite-plus/test";

import { OFFERED_PERSONAS, offeredPersona } from "./AutoPersonaRow.logic";

describe("AutoPersonaRow logic", () => {
  it("offers neutral, product and delivery, in that order, and not custom", () => {
    expect(OFFERED_PERSONAS).toEqual(["neutral", "product", "delivery"]);
  });

  it.each([
    { value: "neutral", offered: "neutral" },
    { value: "product", offered: "product" },
    { value: "delivery", offered: "delivery" },
    // `custom` has no text to edit yet, and the server treats it as neutral.
    { value: "custom", offered: "neutral" },
  ] as const)("reads $value as $offered", ({ value, offered }) => {
    expect(offeredPersona(value)).toBe(offered);
  });
});
