import { describe, expect, it } from "vite-plus/test";

import { offeredPersona } from "./AutoPersonaRow.logic";

describe("AutoPersonaRow logic", () => {
  it.each([
    { value: "delivery", offered: "delivery" },
    // `custom` has no text to edit yet, and the server treats it as neutral.
    { value: "custom", offered: "neutral" },
  ] as const)("reads $value as $offered", ({ value, offered }) => {
    expect(offeredPersona(value)).toBe(offered);
  });
});
