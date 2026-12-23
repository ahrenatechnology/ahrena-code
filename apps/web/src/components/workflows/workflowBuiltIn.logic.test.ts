import { describe, expect, it } from "vite-plus/test";

import { startFormOf, startKeyFor, startPayloadOf } from "./workflowBuiltIn.logic";

const fields = { project: "p1", request: "", pullRequest: "", base: "" };

describe("built-in workflow start", () => {
  it("#658/AC-3 offers a form for deliver-issue and review-change only", () => {
    expect(
      ["deliver-issue", "review-change", "build-backend", "constructor"].map(startFormOf),
    ).toEqual(["deliver-issue", "review-change", null, null]);
  });

  it("#658/AC-3 sends deliver-issue the project and an issue URL or a request in words", () => {
    expect(startPayloadOf("deliver-issue", { ...fields, request: "  add a CSV export  " })).toEqual(
      { project: "p1", request: "add a CSV export" },
    );
    expect(
      startPayloadOf("deliver-issue", {
        ...fields,
        request: "https://github.com/acme/shop/issues/11",
        base: " develop ",
      }),
    ).toEqual({
      project: "p1",
      request: "https://github.com/acme/shop/issues/11",
      base: "develop",
    });
  });

  it("#658/AC-3 has nothing to send until the project and the request are given", () => {
    expect(startPayloadOf("deliver-issue", { ...fields, request: "  " })).toBeNull();
    expect(startPayloadOf("deliver-issue", { ...fields, project: "", request: "x" })).toBeNull();
  });

  it("#658/AC-3 sends review-change a pull request address and nothing else", () => {
    const pullRequest = "https://github.com/acme/shop/pull/12";
    expect(
      startPayloadOf("review-change", { ...fields, pullRequest, request: "x", base: "main" }),
    ).toEqual({ project: "p1", pullRequest });
    expect(startPayloadOf("review-change", { ...fields, pullRequest: "12" })).toBeNull();
  });

  it("#658/AC-3 keeps one key for one request, so a retry is the same run", () => {
    let minted = 0;
    const mint = () => `key-${++minted}`;
    const first = startKeyFor(null, "deliver-issue", { project: "p1", request: "a" }, mint);
    const retried = startKeyFor(first, "deliver-issue", { project: "p1", request: "a" }, mint);
    const changed = startKeyFor(retried, "deliver-issue", { project: "p1", request: "b" }, mint);
    expect([first.key, retried.key, changed.key]).toEqual(["key-1", "key-1", "key-2"]);
  });
});
