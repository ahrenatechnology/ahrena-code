import { useGT } from "gt-react";

/** The run header's line on who started it; nothing for a run with no starter recorded. */
export function WorkflowRunStarter({ startedBy }: { readonly startedBy: string | undefined }) {
  const gt = useGT();
  if (startedBy === undefined) return null;
  return (
    <>
      <span aria-hidden>·</span>
      <span>{gt`started by ${{ who: startedBy }}`}</span>
    </>
  );
}
