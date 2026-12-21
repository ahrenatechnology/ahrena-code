import { CopyIcon, ExternalLinkIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import type { ReactElement } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { AwsSessionState, AwsSignInPanelActions } from "./connectionsView";

type PanelState = Extract<AwsSessionState, { readonly kind: "signing-in" }>;

/** The sign-in step, shared by the AWS row and the SSM card: the device code, or a wait on the browser. */
export function AwsSignInPanel({
  sessionName,
  state,
  actions,
  onCancel,
}: {
  readonly sessionName: string;
  readonly state: PanelState;
  readonly actions: AwsSignInPanelActions;
  readonly onCancel?: () => void;
}): ReactElement {
  const gt = useGT();
  const cancel = onCancel ? (
    <Button size="sm" variant="ghost-muted" onClick={onCancel}>
      <T>Cancel</T>
    </Button>
  ) : null;
  if (state.userCode === null) {
    return (
      <div className="space-y-2 py-1">
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Spinner size="sm" tone="muted" className="mt-0.5 shrink-0" />
          <T>Finish signing in on the page the AWS CLI opened in your browser.</T>
        </p>
        {cancel ? <div className="flex flex-wrap items-center gap-2">{cancel}</div> : null}
      </div>
    );
  }
  return (
    <div className="space-y-2 py-1">
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <Spinner size="sm" tone="muted" className="mt-0.5 shrink-0" />
        {gt`Open the browser, sign in and check that the code on the page is this one. The code is valid for ${{ time: state.codeRemaining }} more.`}
      </p>
      <p className="text-lg font-semibold">
        <span className="font-mono tabular-nums">{state.userCode}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => actions.onCopyCode(state.userCode ?? "")}
        >
          <CopyIcon />
          <T>Copy code</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => actions.onOpenBrowser(sessionName)}>
          <ExternalLinkIcon />
          <T>Open browser</T>
        </Button>
        {cancel}
      </div>
    </div>
  );
}
