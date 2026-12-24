import { describe, expect, it } from "@effect/vitest";

import { allowedApiPath } from "./apiPath.ts";

describe("allowedApiPath", () => {
  it.each([
    ["/repos/octo/hello", "repos/octo/hello", "octo/hello"],
    ["/repos/octo/hello/pulls/1/files", "repos/octo/hello/pulls/1/files", "octo/hello"],
    ["/repos/octo/hello/contents/a b.ts/", "repos/octo/hello/contents/a%20b.ts", "octo/hello"],
    ["/orgs/octo/teams", "orgs/octo/teams", null],
    ["/rate_limit", "rate_limit", null],
  ])("allows %s", (input, path, repository) => {
    expect(allowedApiPath(input)).toEqual({ path, repository });
  });

  it.each([
    "repos/octo/hello",
    "/",
    "/user",
    "/repos/octo",
    "/orgs/octo",
    "/orgs/octo/members",
    "/orgs/octo/teams/core",
    "/rate_limit/x",
    "/repos/octo/hello/../../../user",
    "/repos/octo/hello/./pulls",
    "/repos/../user",
    "/repos/octo/..",
    "/repos/octo/hello/%2e%2e/%2e%2e/%2e%2e/user",
    "/repos/octo/hello%2F..%2F..",
    "/repos/octo/hello/..\\..\\user",
    "/repos/octo//hello",
    "//evil.example/repos/octo/hello",
    "https://evil.example/repos/octo/hello",
    "/repos/octo/hello?per_page=1",
    "/repos/octo/hello#frag",
    "/repos/octo/hello/\npulls",
    "/graphql",
    "/repos/octo/hello/secret-scanning/alerts",
    "/repos/octo/hello/Secret-Scanning/alerts/1",
    "/repos/octo/hello/hooks",
    "/repos/octo/hello/HOOKS/1/deliveries",
  ])("refuses %j", (input) => {
    expect(allowedApiPath(input)).toBeNull();
  });
});
