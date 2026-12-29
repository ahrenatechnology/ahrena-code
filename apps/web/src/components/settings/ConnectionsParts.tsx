import { MoreVerticalIcon, XIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState, type ComponentProps, type ReactElement, type ReactNode } from "react";

import { Alert, AlertAction } from "../ui/alert";
import { Button } from "../ui/button";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { AwsSessionTime, AwsSessionWord } from "./connectionsView";

/** The one word per AWS session state, shared by every surface that names it. */
export function awsSessionWord(
  state: AwsSessionWord | "not-checked",
  gt: ReturnType<typeof useGT>,
): string {
  switch (state) {
    case "valid":
      return gt`Valid`;
    case "expiring":
      return gt`Expiring`;
    case "expired":
      return gt({ context: "AWS session state, feminine" })`Expired`;
    case "check-failed":
      return gt({ context: "AWS session state" })`Check failed`;
    case "signing-in":
      return gt`Waiting for you`;
    case "none":
      return gt`No session`;
    case "unavailable":
      return gt`AWS CLI unavailable`;
    case "removed":
      return gt`Session removed`;
    case "not-checked":
      return gt({ context: "AWS session state, feminine" })`Not checked`;
  }
}

export function awsSessionPhrase(time: AwsSessionTime, gt: ReturnType<typeof useGT>): string {
  switch (time.phrase) {
    case "expires":
      return gt`expires at ${{ time: time.atTime }}`;
    case "expired":
      return gt`expired at ${{ time: time.atTime }}`;
    case "last-known":
      return gt`last known expiry ${{ time: time.atTime }}`;
  }
}

/** Wraps a control that is disabled so its reason can still be read by hover and by keyboard focus. */
export function DisabledReason({
  reason,
  children,
}: {
  readonly reason: string | null;
  readonly children: ReactNode;
}): ReactElement {
  if (reason === null) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="inline-flex rounded-md" />}>
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{reason}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * An error alert the person can close. Closing lasts while it stays mounted: the caller keys it by
 * the failure, so a new failure mounts a new alert that shows again.
 */
export function ClosableAlert({
  children,
  ...props
}: ComponentProps<typeof Alert>): ReactElement | null {
  const gt = useGT();
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  return (
    <Alert {...props}>
      {children}
      <AlertAction>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Close alert`}
          onClick={() => setClosed(true)}
        >
          <XIcon />
        </Button>
      </AlertAction>
    </Alert>
  );
}

/** The `⋯` menu of a row; the caller supplies the items. */
export function RowMenu({
  disabled = false,
  children,
}: {
  readonly disabled?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost-muted"
            disabled={disabled}
            aria-label={gt`More actions`}
          />
        }
      >
        <MoreVerticalIcon />
      </MenuTrigger>
      <MenuPopup align="end">{children}</MenuPopup>
    </Menu>
  );
}

/** A confirmation the person must answer: a title, one sentence, a way out and the destructive action. */
export function ConfirmConnectionDialog({
  open,
  onOpenChange,
  title,
  description,
  cancelLabel,
  confirmLabel,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
}): ReactElement {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>{cancelLabel}</AlertDialogClose>
          <Button
            variant="destructive"
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
