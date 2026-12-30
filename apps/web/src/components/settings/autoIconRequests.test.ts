import { AutoIconError } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { autoIconFailure } from "./autoIconRequests";

describe("autoIconFailure", () => {
  it("#1194/AC-5 keeps the typed reason of an Auto icon error", () => {
    expect(autoIconFailure(new AutoIconError({ reason: "quota" }))).toBe("quota");
  });

  it("#1194/AC-5 reduces any other error to a generic failure, dropping its text", () => {
    expect(autoIconFailure(new Error("upstream body"))).toBe("failed");
  });
});
