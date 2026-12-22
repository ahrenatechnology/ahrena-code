import type { PullRequestState } from "@t3tools/contracts";
import { T } from "gt-react";
import type { ReactElement } from "react";

import { preloadPullRequestDetailPanel } from "~/components/chat/rightPanelSurfacePreload";
import { textDirection } from "~/textDirection";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { PullRequestMetaLine, PullRequestStateGlyph } from "../pullRequest/pullRequestPresentation";

export function LinkedPullRequestRow({
  link,
  scope,
  onSelect,
}: {
  link: {
    readonly repository: string;
    readonly number: number;
    readonly url: string;
    /** Title and state are absent when nothing has read the pull request yet. */
    readonly title?: string;
    readonly state?: PullRequestState;
    readonly isDraft?: boolean;
    readonly closesIssue?: boolean;
  };
  /** The issue's own repository, left off a pull request that lives in it. */
  scope: string;
  onSelect: (() => void) | null;
}): ReactElement {
  const fullName = `${link.repository}#${link.number}`;
  const body =
    link.state === undefined || link.title === undefined ? (
      <>
        <PullRequestGlyph.link aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm">{fullName}</span>
      </>
    ) : (
      <>
        <PullRequestStateGlyph state={link.state} isDraft={link.isDraft ?? false} />
        <span className="min-w-0 flex-1 truncate text-sm" dir={textDirection(link.title)}>
          {link.title}
        </span>
        <PullRequestMetaLine className="shrink-0 text-xs text-muted-foreground">
          {link.closesIssue ? (
            <span>
              <T>Closes this issue</T>
            </span>
          ) : null}
          <span className="tabular-nums">
            {link.repository.toLowerCase() === scope.toLowerCase() ? "" : link.repository}#
            {link.number}
          </span>
        </PullRequestMetaLine>
      </>
    );
  const className =
    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent";
  return onSelect ? (
    <button
      type="button"
      className={className}
      onPointerEnter={preloadPullRequestDetailPanel}
      onFocus={preloadPullRequestDetailPanel}
      onClick={onSelect}
    >
      {body}
    </button>
  ) : (
    <a href={link.url} target="_blank" rel="noopener noreferrer" className={className}>
      {body}
    </a>
  );
}
