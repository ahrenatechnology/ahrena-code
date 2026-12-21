import type { ReactElement, ReactNode } from "react";

import { textDirection } from "../../textDirection";
import { cn } from "~/lib/utils";

/**
 * The environment on a row that has tags: the icon and the whole label, or the icon alone, never
 * a clipped "L..". A label that does not fit wraps below a box one line high and is hidden.
 */
export function SidebarTaggedEnvironment(props: {
  icon: ReactNode;
  label: string;
  className?: string | undefined;
}): ReactElement {
  return (
    <span
      className={cn(
        "flex h-4 flex-wrap content-start gap-x-1.5 overflow-hidden text-secondary-label text-xs",
        props.className,
        // After the row's classes, whose min-w-0 would let the icon shrink to nothing.
        "min-w-4",
      )}
    >
      <span className="flex h-4 items-center">{props.icon}</span>
      <span className="whitespace-nowrap leading-4" dir={textDirection(props.label)}>
        {props.label}
      </span>
    </span>
  );
}
