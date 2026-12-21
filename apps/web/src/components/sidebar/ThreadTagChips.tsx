import { part, plural, useGT } from "gt-react";
import type { ReactElement, SyntheticEvent } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// The chip sits inside a row that is itself a button: clicks, keys and the row's drag sensor
// (which starts on pointerdown) must not reach it.
const keepToChip = (event: SyntheticEvent) => event.stopPropagation();

function TagChip(props: {
  tag: string;
  matched: boolean;
  interactive: boolean;
  onSelectTag: ((tag: string) => void) | undefined;
}) {
  const gt = useGT();
  // Short tags and the matched tag keep their width; longer ones give way, but never below a few letters.
  const keepsWidth = props.matched || props.tag.length <= 6;
  const chipClassName = cn("min-w-0 shrink", keepsWidth ? "max-w-full shrink-0" : "min-w-15");
  const text = (
    <span className={cn("min-w-0 truncate", !props.matched && "max-w-28")}>{props.tag}</span>
  );
  if (!props.interactive) {
    return (
      <Badge variant="outline" className={chipClassName}>
        {text}
      </Badge>
    );
  }
  // The button is 24px tall for the target-size rule; the chip draws 18px of it.
  const label = gt`Show chats tagged ${{ tag: props.tag }}`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          className={cn(
            "-my-[3px] flex h-6 cursor-pointer items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            chipClassName,
          )}
          onClick={(event) => {
            event.stopPropagation();
            props.onSelectTag?.(props.tag);
          }}
          onKeyDown={keepToChip}
          onDoubleClick={keepToChip}
          onPointerDown={keepToChip}
          onMouseDown={keepToChip}
        />
      }
      side="top"
      label={label}
    >
      <Badge variant="outline" className="min-w-0 max-w-full shrink">
        {text}
      </Badge>
    </SharedTooltipTrigger>
  );
}

/**
 * A chat's tags on its sidebar row: the first two, or the first plus +N. While a #tag search is
 * active, `matchedTag` leads and stays whole. Chips are buttons that fill the search through
 * `onSelectTag`; `interactive={false}` makes them labels, for a row that is itself the click target.
 */
export function ThreadTagChips(props: {
  tags: ReadonlyArray<string>;
  matchedTag?: string | null | undefined;
  interactive?: boolean | undefined;
  onSelectTag?: ((tag: string) => void) | undefined;
  className?: string | undefined;
}): ReactElement {
  const gt = useGT();
  const matchedTag = props.matchedTag ?? null;
  const interactive = props.interactive ?? true;
  // Two tags show both; more show one and +N, so +N never meets the provider icon at the narrowest width.
  const max = props.tags.length <= 2 ? 2 : 1;
  const ordered =
    matchedTag !== null && props.tags.includes(matchedTag)
      ? [matchedTag, ...props.tags.filter((tag) => tag !== matchedTag)]
      : props.tags;
  const shown = ordered.slice(0, max);
  const rest = ordered.slice(max);
  return (
    <span
      data-testid="thread-tag-chips"
      className={cn("flex min-w-0 items-center gap-1", props.className)}
    >
      {shown.map((tag) => (
        <TagChip
          key={tag}
          tag={tag}
          matched={tag === matchedTag}
          interactive={interactive}
          onSelectTag={props.onSelectTag}
        />
      ))}
      {rest.length > 0 ? (
        <SharedTooltipTrigger
          render={
            <Badge
              variant="secondary"
              role="img"
              aria-label={gt`${plural(
                { count: rest.length },
                {
                  one: part`${{ count: rest.length }} more tag: ${{ tags: rest.join(", ") }}`,
                  other: part`${{ count: rest.length }} more tags: ${{ tags: rest.join(", ") }}`,
                },
              )}`}
            />
          }
          side="top"
          label={rest.join(", ")}
        >
          +{rest.length}
        </SharedTooltipTrigger>
      ) : null}
    </span>
  );
}
