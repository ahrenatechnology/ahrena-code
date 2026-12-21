import type { ReactElement } from "react";
import { part, plural, useGT } from "gt-react";
import { HashIcon, TagIcon, XIcon } from "lucide-react";

import type { TagCount } from "@t3tools/client-runtime/state/thread-tags";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";

export type ThreadTagProblem = "too-long" | "multiline" | "already-has";

/**
 * The tag editor of one chat. The state layer owns the draft and decides `problem`, `caseVariant`
 * and `suggestions`; `pendingTags` are the tags whose change is in flight, adds and removals alike.
 */
export function ThreadTagsDialogView(props: {
  tags: ReadonlyArray<string>;
  pendingTags: ReadonlyArray<string>;
  draft: string;
  maxTagLength: number;
  /** Blocks Add and is shown as an error. */
  problem: ThreadTagProblem | null;
  /** An existing tag that differs from the draft only by case: a warning that does not block Add. */
  caseVariant: string | null;
  /** Tags used by other chats of the environment, already filtered by the draft. */
  suggestions: ReadonlyArray<TagCount>;
  onDraftChange: (draft: string) => void;
  onAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  onClose: () => void;
}): ReactElement {
  const gt = useGT();
  const value = props.draft.trim();
  const showsProblem = props.problem !== null && value !== "";
  const showsCaseWarning = !showsProblem && props.caseVariant !== null && value !== "";
  const problemText =
    props.problem === "too-long"
      ? gt`A tag can have at most ${{ max: props.maxTagLength }} characters.`
      : props.problem === "multiline"
        ? gt`A tag must be a single line of text.`
        : props.problem === "already-has"
          ? gt`This chat already has the tag ${{ tag: value }}.`
          : null;
  const pendingAdds = props.pendingTags.filter((tag) => !props.tags.includes(tag));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (value !== "" && props.problem === null) props.onAddTag(value);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <TagIcon className="size-4" />
                {gt`Tags`}
              </span>
            </DialogTitle>
            <DialogDescription>
              {gt`Search #tag in the sidebar to list the chats that use it.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <ul aria-label={gt`Tags`} className="mb-3 flex min-h-7 flex-wrap items-center gap-1.5">
              {props.tags.length === 0 && pendingAdds.length === 0 ? (
                <li className="text-sm text-muted-foreground">{gt`This chat has no tags yet`}</li>
              ) : null}
              {props.tags.map((tag) => (
                <li key={tag} className="flex">
                  <Badge size="lg" variant="secondary">
                    <span className="min-w-0 max-w-56 truncate">{tag}</span>
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost-muted"
                      className="-me-0.5"
                      aria-label={gt`Remove tag ${{ tag }}`}
                      disabled={props.pendingTags.includes(tag)}
                      onClick={() => props.onRemoveTag(tag)}
                    >
                      {props.pendingTags.includes(tag) ? <Spinner size="xs" /> : <XIcon />}
                    </Button>
                  </Badge>
                </li>
              ))}
              {pendingAdds.map((tag) => (
                <li key={`pending-${tag}`} className="flex opacity-70">
                  <Badge size="lg" variant="secondary">
                    <span className="min-w-0 max-w-56 truncate">{tag}</span>
                    <Spinner size="xs" aria-label={gt`Saving tag…`} />
                  </Badge>
                </li>
              ))}
            </ul>
            <div className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Input
                  variant="neutral"
                  aria-label={gt`Add a tag`}
                  aria-invalid={showsProblem ? true : undefined}
                  placeholder={gt`Add a tag`}
                  autoFocus
                  dir="auto"
                  value={props.draft}
                  onChange={(event) => props.onDraftChange(event.target.value)}
                />
                {showsProblem ? (
                  <p role="alert" className="text-xs text-destructive-foreground">
                    {problemText}
                  </p>
                ) : null}
                {showsCaseWarning ? (
                  <p role="status" className="text-xs text-warning-foreground">
                    {gt`A tag ${{ tag: props.caseVariant }} already exists, with different capitalization.`}
                  </p>
                ) : null}
              </div>
              <Button
                type="submit"
                variant="outline"
                disabled={value === "" || props.problem !== null}
              >
                {gt`Add`}
              </Button>
            </div>
            {props.suggestions.length > 0 ? (
              <div className="mt-3 flex flex-col">
                <span className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                  {gt`Used in other chats`}
                </span>
                {props.suggestions.map(({ tag, count }) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => props.onAddTag(tag)}
                    className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
                  >
                    <HashIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{tag}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {gt`${plural(
                        { count },
                        {
                          one: part`${{ count }} chat`,
                          other: part`${{ count }} chats`,
                        },
                      )}`}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" onClick={props.onClose}>
              {gt({ context: "closes the chat tags dialog" })`Done`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
