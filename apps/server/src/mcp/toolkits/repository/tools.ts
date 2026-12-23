import { McpCapabilityUnavailableError, OrchestratorMcpFailure } from "@t3tools/contracts";
import { SourceControlRestReadError } from "@t3tools/source-control-core/server/driver";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { GitHubApiPathRefusedError } from "../../../githubReads/apiPath.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { isGitHubRepositoryName } from "../../repositoryScope.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  Orchestrator.OrchestratorV2,
  ProjectService.ProjectService,
];

export class GitHubRepositoryRequiredError extends Schema.TaggedError<GitHubRepositoryRequiredError>()(
  "GitHubRepositoryRequiredError",
  {},
) {
  override get message(): string {
    return "This thread has no GitHub repository. Pass repository as owner/name.";
  }
}

const RepositoryToolError = Schema.Union([
  OrchestratorMcpFailure,
  McpCapabilityUnavailableError,
  GitHubRepositoryRequiredError,
  GitHubApiPathRefusedError,
  SourceControlRestReadError,
]);

const repository = Schema.optional(
  Schema.String.check(isGitHubRepositoryName).annotate({
    description: "GitHub owner/name. Default: this thread's repository.",
  }),
);

const RepositoryReadTool = Tool.make("repository_read", {
  description: "A repository's default branch, visibility, merge methods and your permission.",
  parameters: Schema.Struct({ repository }),
  success: Schema.Struct({
    repository: Schema.String,
    defaultBranch: Schema.String,
    visibility: Schema.String,
    mergeMethods: Schema.Array(Schema.String),
    viewerPermission: Schema.NullOr(Schema.String),
  }),
  failure: RepositoryToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read repository")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const CiRunsTool = Tool.make("ci_runs", {
  description:
    "Workflow runs on a branch, newest first. One-time read: to wait for a run or deploy, poll it from a background command.",
  parameters: Schema.Struct({
    repository,
    branch: Schema.optional(
      Schema.NonEmptyString.annotate({ description: "Default: the default branch." }),
    ),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).annotate({
        description: "Default: 20.",
      }),
    ),
  }),
  success: Schema.Struct({
    repository: Schema.String,
    branch: Schema.String,
    runs: Schema.Array(
      Schema.Struct({
        name: Schema.NullOr(Schema.String),
        status: Schema.NullOr(Schema.String),
        conclusion: Schema.NullOr(Schema.String),
        headSha: Schema.String,
        url: Schema.String,
      }),
    ),
  }),
  failure: RepositoryToolError,
  dependencies,
})
  .annotate(Tool.Title, "List CI runs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const RelatedIssue = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  url: Schema.String,
});

const IssueRelationsTool = Tool.make("issue_relations", {
  description: "An issue's parent, sub-issues and the PRs that reference it.",
  parameters: Schema.Struct({
    repository,
    number: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  success: Schema.Struct({
    repository: Schema.String,
    parent: Schema.NullOr(RelatedIssue),
    subIssues: Schema.Array(RelatedIssue),
    linkedPullRequests: Schema.Array(RelatedIssue),
    truncated: Schema.Boolean,
  }),
  failure: RepositoryToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read issue relations")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const GitHubApiReadTool = Tool.make("github_api_read", {
  description:
    "GET a GitHub REST path no other tool covers: /repos/{owner}/{repo}/..., /orgs/{org}/teams or /rate_limit.",
  parameters: Schema.Struct({
    path: Schema.NonEmptyString.check(Schema.isMaxLength(2000)),
    query: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
  success: Schema.Struct({
    body: Schema.String.annotate({ description: "JSON text." }),
    nextPage: Schema.NullOr(Schema.Int).annotate({ description: "Pass as query.page." }),
    truncated: Schema.Boolean.annotate({
      description: "The body was cut: lower query.per_page or read a narrower path.",
    }),
  }),
  failure: RepositoryToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read GitHub API")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

export const RepositoryToolkit = Toolkit.make(
  RepositoryReadTool,
  CiRunsTool,
  IssueRelationsTool,
  GitHubApiReadTool,
);
