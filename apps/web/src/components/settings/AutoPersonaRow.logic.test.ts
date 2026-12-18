import { describe, expect, it } from "vite-plus/test";

import { offeredPersona } from "./AutoPersonaRow.logic";

describe("AutoPersonaRow logic", () => {
  it.each([
    { value: "delivery", offered: "delivery" },
    { value: "custom", offered: "neutral" },
  ] as const)("reads $value as $offered", ({ value, offered }) => {
    expect(offeredPersona(value)).toBe(offered);
  });
});
