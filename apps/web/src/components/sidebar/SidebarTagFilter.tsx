import type { TagCount } from "@t3tools/client-runtime/state/thread-tags";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, TagIcon } from "lucide-react";
import { useId, useState } from "react";

/** The tags in use, as one-pick filter rows; picking the active tag again clears it. */
export function SidebarTagFilter(props: {
  readonly tags: readonly TagCount[];
  readonly activeTag: string | null;
  readonly onSelectTag: (tag: string | null) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(props.activeTag !== null);
  const panelId = useId();

  return (
    <div className="shrink-0 border-t border-border/70 p-1">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
        className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-base outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-7 sm:text-sm"
      >
        <TagIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          {props.activeTag === null ? gt`All tags` : `#${props.activeTag}`}
        </span>
        {expanded ? (
          <ChevronUpIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )}
      </button>
      {expanded ? (
        <div
          id={panelId}
          role="group"
          aria-label={gt`Filter by tag`}
          className="max-h-[min(14rem,calc(var(--available-height)-10rem))] overflow-y-auto"
        >
          {props.tags.map(({ tag, count }) => {
            const active = tag === props.activeTag;
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={active}
                onClick={() => props.onSelectTag(active ? null : tag)}
                className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-base outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-7 sm:text-sm"
              >
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {active ? <CheckIcon aria-hidden className="size-3.5" /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate">{tag}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
