import {
  IssueClosedError,
  IssueModelRequiredError,
  IssueOperationError,
  IssueTooLongError,
  IssueTrackerKind,
  IssueUnavailableError,
  IssueUnmappedRepositoryError,
  ProviderDriverKind,
  ProviderInstanceId,
  StartDevelopmentFailedError,
  type ServerProvider,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  findIssueProject,
  issueStartAction,
  startDevelopmentFailureFields,
  startDevelopmentModel,
  startDevelopmentRejection,
} from "./issueDevelopment.logic";

const key = {
  tracker: IssueTrackerKind.make("github"),
  host: "github.com",
  scope: "acme/demo",
  key: "7",
};
const failed = (stage: "launch" | "link" | "send", reason: "failed" | "provider-disabled") =>
  new StartDevelopmentFailedError({ ...key, stage, reason, correlationId: "c-1" });
const operation = (reason?: "rate-limited" | "not-found") =>
  new IssueOperationError({
    operation: "startDevelopment",
    detail: "SECRET upstream text",
    ...(reason === undefined ? {} : { reason }),
  });
const unavailable = (reason: "unauthenticated" | "tool-missing") =>
  new IssueUnavailableError({ reason });

const failure = (value: object) => ({ kind: "failed", failure: value });
const tracker = (cause: string) => failure({ kind: "tracker", cause });

describe("startDevelopmentRejection", () => {
  it.each([
    [failed("launch", "failed"), failure({ kind: "not-created", correlationId: "c-1" })],
    [failed("link", "failed"), failure({ kind: "not-started", correlationId: "c-1" })],
    [failed("send", "failed"), failure({ kind: "not-started", correlationId: "c-1" })],
    [failed("launch", "provider-disabled"), failure({ kind: "provider-disabled" })],
    [new IssueClosedError(key), failure({ kind: "issue-closed" })],
    [new IssueTooLongError(key), failure({ kind: "issue-too-long" })],
    [new IssueModelRequiredError(key), { kind: "model-required" }],
    [new IssueUnmappedRepositoryError(key), { kind: "unmapped" }],
    [operation("rate-limited"), tracker("rate-limited")],
    [operation("not-found"), tracker("other")],
    [operation(), tracker("other")],
    [unavailable("unauthenticated"), tracker("unauthenticated")],
    [unavailable("tool-missing"), tracker("unavailable")],
    [new Error("socket closed"), tracker("other")],
  ])("#253 reads %s by its fields", (error, expected) => {
    expect(startDevelopmentRejection(error)).toEqual(expected);
  });

  it("reports a failure with the issue and safe error fields, never its text", () => {
    const at = { operation: "issues.startDevelopment", environmentId: "env", ...key };
    const input = { ...key, creationSource: "web" };
    const fields = (error: unknown) => startDevelopmentFailureFields("env" as never, input, error);

    expect(fields(failed("send", "failed"))).toMatchObject({
      ...at,
      errorTag: "StartDevelopmentFailedError",
      stage: "send",
      reason: "failed",
      correlationId: "c-1",
    });
    const rpc = Object.assign(new Error("SECRET"), { _tag: "RpcClientError", traceId: "t-1" });
    expect(fields(rpc)).toMatchObject({ ...at, errorTag: "RpcClientError", traceId: "t-1" });
    expect(fields(rpc)).not.toHaveProperty("creationSource");
    for (const error of [rpc, operation("rate-limited")]) {
      expect(JSON.stringify(fields(error))).not.toContain("SECRET");
    }
  });
});

describe("issueStartAction", () => {
  const base = { state: "open", tracker: "github", supported: true, permitted: true } as const;
  it.each([
    [{}, "available"],
    [{ permitted: false }, "forbidden"],
    [{ state: "closed" as const }, "hidden"],
    [{ supported: false }, "hidden"],
    [{ tracker: "linear" }, "hidden"],
  ])("#253/AC-5 AC-9 %o", (change, expected) => {
    expect(issueStartAction({ ...base, ...change })).toBe(expected);
  });
});

describe("findIssueProject", () => {
  const project = (environmentId: string, repository: string) => ({
    environmentId: environmentId as never,
    repositoryIdentity: {
      canonicalKey: `github.com/${repository}`,
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: `git@github.com:${repository}.git`,
      },
      provider: SourceControlProviderKind.make("github"),
      displayName: repository,
      owner: repository.split("/")[0]!,
      name: repository.split("/")[1]!,
    },
  });
  const issue = { environmentId: "env", tracker: "github", host: "GitHub.com", scope: "Acme/Demo" };

  it("#253/AC-6 matches the repository on the issue's own environment", () => {
    const mine = project("env", "acme/demo");
    expect(findIssueProject([project("other", "acme/demo"), mine], issue)).toBe(mine);
    expect(findIssueProject([project("env", "acme/else")], issue)).toBeUndefined();
  });
});

describe("startDevelopmentModel", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const entries = (status: ServerProvider["auth"]["status"]) =>
    deriveProviderInstanceEntries([
      {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [],
      },
    ]);
  const configured = { instanceId, model: "gpt", options: [{ id: "effort", value: "high" }] };

  it("#253/AC-1 AC-2 sends the default with its options, or the pick", () => {
    const ready = entries("authenticated");
    expect(startDevelopmentModel({ configured, picked: null, entries: ready })).toEqual({
      selection: configured,
      isProjectDefault: true,
    });
    const picked = { instanceId, model: "other" };
    expect(startDevelopmentModel({ configured, picked, entries: ready })).toEqual({
      selection: picked,
      isProjectDefault: false,
    });
    const again = { instanceId, model: "gpt" };
    expect(startDevelopmentModel({ configured, picked: again, entries: ready })).toEqual({
      selection: configured,
      isProjectDefault: true,
    });
  });

  it("#253/AC-3 selects nothing without a default that can run", () => {
    expect(
      startDevelopmentModel({ configured: null, picked: null, entries: entries("authenticated") }),
    ).toEqual({ selection: null, reason: "no-default" });
    expect(
      startDevelopmentModel({ configured, picked: null, entries: entries("unauthenticated") }),
    ).toEqual({ selection: null, reason: "default-unavailable" });
  });
});
