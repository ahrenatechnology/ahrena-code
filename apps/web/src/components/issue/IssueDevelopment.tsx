import type {
  IssueLinkedSessionPullRequest,
  IssueLinkedThreadsResult,
  ThreadId,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import type { ReactElement } from "react";

import { textDirection } from "~/textDirection";

import { PullRequestSection } from "../pullRequest/PullRequestSummaryTab";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { LinkedPullRequestRow } from "./LinkedPullRequestRow";

export type IssueDevelopmentThread = IssueLinkedThreadsResult["threads"][number];

export type IssueDevelopmentThreads =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly threads: ReadonlyArray<IssueDevelopmentThread> };

export interface IssueDevelopmentProps {
  readonly surface: "preview" | "panel";
  /** The issue's own repository, left off a pull request that lives in it. */
  readonly repository: string;
  readonly startAction: "available" | "forbidden" | "hidden";
  /** Visible threads only, in the server's order: active first, then most recent. */
  readonly threads: IssueDevelopmentThreads;
  readonly openKey?: string;
  readonly onStart: () => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onShowAllThreads: () => void;
  readonly onRetry: () => void;
  readonly onSelectPullRequest?: (pullRequest: IssueLinkedSessionPullRequest) => void;
}

const PREVIEW_PULL_REQUEST_LIMIT = 2;

const THREAD_BADGES = {
  running: { variant: "info", label: msg("Working") },
  waiting: { variant: "warning", label: msg("Awaiting Input") },
  completed: {
    variant: "success",
    label: msg({ context: "state of an issue's thread" })`Completed`,
  },
  failed: { variant: "error", label: msg("Failed") },
} as const;

const isActive = (thread: IssueDevelopmentThread) =>
  thread.state === "running" || thread.state === "waiting";

/** The start action and the linked thread of an issue, as the preview footer or the panel section. */
export function IssueDevelopment(props: IssueDevelopmentProps): ReactElement | null {
  const gt = useGT();
  const { surface, startAction, threads } = props;
  if (startAction === "hidden" && threads.status === "ready" && threads.threads.length === 0) {
    return null;
  }
  if (surface === "preview") {
    return (
      <div className="border-t p-3">
        <DevelopmentBlock {...props} />
      </div>
    );
  }
  return (
    <PullRequestSection
      title={gt`Development`}
      {...(props.openKey === undefined ? {} : { openKey: props.openKey })}
    >
      <div className="px-4 pb-3">
        <DevelopmentBlock {...props} />
      </div>
    </PullRequestSection>
  );
}

function DevelopmentBlock(props: IssueDevelopmentProps) {
  const { surface, threads, onOpenThread } = props;
  if (threads.status === "loading") {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  const shown = threads.status === "ready" ? threads.threads[0] : undefined;
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {threads.status === "failed" ? (
        <Alert variant="error" size="compact">
          <AlertDescription>
            <T>Could not load the threads of this issue.</T>
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={props.onRetry}>
              <T context="button, repeats what failed">Try again</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {threads.status === "ready" && shown === undefined && surface === "panel" ? (
        <p className="text-muted-foreground text-xs">
          <T>No threads yet.</T>
        </p>
      ) : null}
      {shown === undefined ? null : <ThreadCard {...props} thread={shown} />}
      {shown !== undefined && isActive(shown) ? (
        <Button size="sm" onClick={() => onOpenThread(shown.id)}>
          <T>Open thread</T>
        </Button>
      ) : (
        <StartAction startAction={props.startAction} onStart={props.onStart} />
      )}
      {threads.status === "ready" && threads.threads.length > 1 ? (
        <Button size="xs" variant="ghost" onClick={props.onShowAllThreads}>
          <T>
            See all threads (<Var>{threads.threads.length}</Var>)
          </T>
        </Button>
      ) : null}
    </div>
  );
}

function ThreadCard({
  thread,
  surface,
  repository,
  onOpenThread,
  onSelectPullRequest,
}: IssueDevelopmentProps & { readonly thread: IssueDevelopmentThread }) {
  const m = useMessages();
  const gt = useGT();
  const badge = thread.state === undefined ? null : THREAD_BADGES[thread.state];
  const pullRequests = thread.pullRequests ?? [];
  const listed =
    surface === "preview" ? pullRequests.slice(0, PREVIEW_PULL_REQUEST_LIMIT) : pullRequests;
  const unlisted = pullRequests.length - listed.length;
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-1.5 rounded-lg border p-2">
      <div className="flex w-full min-w-0 items-center gap-1.5">
        {badge === null ? null : <Badge variant={badge.variant}>{m(badge.label)}</Badge>}
        <span className="min-w-0 truncate text-sm" dir={textDirection(thread.title)}>
          {thread.title}
        </span>
      </div>
      {listed.length === 0 ? null : (
        <div className="flex w-full min-w-0 flex-col">
          {listed.map((pullRequest) => (
            <LinkedPullRequestRow
              key={`${pullRequest.host}/${pullRequest.repository}#${pullRequest.number}`}
              link={{
                repository: pullRequest.repository,
                number: pullRequest.number,
                url: pullRequest.url,
                ...pullRequest.snapshot,
              }}
              scope={repository}
              onSelect={onSelectPullRequest ? () => onSelectPullRequest(pullRequest) : null}
            />
          ))}
        </div>
      )}
      {unlisted > 0 ? (
        <Button size="xs" variant="ghost" onClick={() => onOpenThread(thread.id)}>
          {gt`${plural(
            { count: unlisted },
            {
              one: part`${{ count: unlisted }} more pull request`,
              other: part`${{ count: unlisted }} more pull requests`,
            },
          )}`}
        </Button>
      ) : null}
      {isActive(thread) ? null : (
        <Button size="sm" variant="outline" onClick={() => onOpenThread(thread.id)}>
          <T>Open thread</T>
        </Button>
      )}
    </div>
  );
}

function StartAction({
  startAction,
  onStart,
}: Pick<IssueDevelopmentProps, "startAction" | "onStart">) {
  const gt = useGT();
  if (startAction === "hidden") return null;
  if (startAction === "available") {
    return (
      <Button size="sm" onClick={onStart}>
        <T>Start development</T>
      </Button>
    );
  }
  // `aria-disabled` rather than `disabled`, which would drop focus and the reason's tooltip.
  return (
    <SharedTooltipTrigger
      render={<Button size="sm" aria-disabled="true" />}
      label={gt`You do not have permission to start threads on this environment.`}
    >
      <T>Start development</T>
    </SharedTooltipTrigger>
  );
}
