import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { openExplicitHandoffDialog } from "~/state/explicitHandoff";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function useExplicitHandoffBannerItem(
  shell: EnvironmentThreadShell | null | undefined,
): ComposerBannerStackItem | null {
  const gt = useGT();
  if (!shell) return null;
  const handoff = shell.explicitHandoff;
  if (handoff?.status === "ready")
    return {
      id: `explicit-handoff:${handoff.intentId}`,
      variant: "info",
      icon: <ArrowRightIcon />,
      title: gt`Handoff ready`,
      description: handoff.reason,
      actions: (
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            openExplicitHandoffDialog({ environmentId: shell.environmentId, threadId: shell.id })
          }
        >{gt`Review handoff`}</Button>
      ),
    };
  const target = handoff?.status === "committed" ? handoff.targetThreadId : shell.continuationFrom;
  if (!target) return null;
  return {
    id: `explicit-handoff-link:${shell.id}`,
    variant: "info",
    icon: <ArrowRightIcon />,
    title:
      handoff?.status === "committed"
        ? gt`This task continues in another chat`
        : gt`Continued from another chat`,
    description: handoff?.status === "committed" ? handoff.reason : undefined,
    actions: (
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams({ environmentId: shell.environmentId, threadId: target })}
      >{gt`Open linked chat`}</Link>
    ),
  };
}
