import { describe, expect, it } from "@effect/vitest";

import { brandEnvironmentValue } from "./brandEnvironment.ts";

describe("brandEnvironmentValue", () => {
  it("#1053/AC-2 ignores T3 Code's variables", () => {
    expect(
      brandEnvironmentValue(
        { T3CODE_HOME: "/t3", T3CODE_PORT: "3773", T3CODE_HOST: "0.0.0.0" },
        "AHRENA_CODE_HOME",
      ),
    ).toBeUndefined();
  });

  it("#1053/AC-1 reads the Ahrena variable", () => {
    expect(
      brandEnvironmentValue(
        { AHRENA_CODE_HOME: "/ahrena", T3CODE_HOME: "/t3" },
        "AHRENA_CODE_HOME",
      ),
    ).toBe("/ahrena");
  });
});
