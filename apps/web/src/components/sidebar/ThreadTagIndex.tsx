import type { ReactElement } from "react";
import type { TagCount } from "@t3tools/client-runtime/state/thread-tags";
import { T, useGT, Var } from "gt-react";

import { Badge } from "../ui/badge";

/** The tags in use, each a chip that fills the search. With none, says how to add one. */
function ThreadTagIndex(props: {
  heading: string;
  tags: ReadonlyArray<TagCount>;
  onSelectTag: (tag: string) => void;
}) {
  const gt = useGT();
  if (props.tags.length === 0) {
    return (
      <p className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
        {gt`No tags yet. Add one from a chat's menu: Tags…`}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 px-2 py-2">
      <span className="text-xs font-medium text-sidebar-muted-foreground">{props.heading}</span>
      <ul className="flex flex-wrap gap-1.5">
        {props.tags.map(({ tag, count }) => (
          <li key={tag} className="flex">
            <Badge
              size="lg"
              variant="secondary"
              render={
                <button
                  type="button"
                  aria-label={gt`Show chats tagged ${{ tag }}`}
                  onClick={() => props.onSelectTag(tag)}
                />
              }
            >
              <span className="min-w-0 max-w-40 truncate">{tag}</span>
              <span className="text-muted-foreground tabular-nums">{count}</span>
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * What the sidebar lists for `#tag` when no chat matches, and for a bare `#`: a line saying so,
 * then the tags in use. `tags` is already narrowed to the ones close to `tag`, or all of them.
 */
export function ThreadTagSearchEmpty(props: {
  tag: string;
  tags: ReadonlyArray<TagCount>;
  onSelectTag: (tag: string) => void;
}): ReactElement {
  const gt = useGT();
  return (
    <div role="status" className="flex flex-col">
      <p className="px-2 pt-6 pb-2 text-center text-xs text-sidebar-muted-foreground">
        {props.tag === "" ? (
          gt`Pick a tag to list its chats`
        ) : (
          <T>
            No chats tagged{" "}
            <span className="inline-block max-w-full wrap-anywhere">
              <Var>{`#${props.tag}`}</Var>
            </span>
          </T>
        )}
      </p>
      <ThreadTagIndex heading={gt`Tags in use`} tags={props.tags} onSelectTag={props.onSelectTag} />
    </div>
  );
}
