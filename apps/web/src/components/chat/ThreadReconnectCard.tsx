import type { ConnectionFailure } from "@t3tools/shared/connectionFailure";
import { CloudOffIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import type { ReactElement } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";

type Gt = ReturnType<typeof useGT>;

export interface ThreadReconnectCardProps {
  readonly kind: ConnectionFailure;
  /** The tunnel's name when the thread's environment is bound to one. */
  readonly machineLabel: string | null;
  /** A device code is meant to be read and typed in the browser: it is shown as it is. */
  readonly deviceCode: { readonly userCode: string; readonly verificationUri: string } | null;
  readonly busy: boolean;
  /** False on a client with no desktop bridge, which cannot reach the tunnel. */
  readonly supported: boolean;
  readonly onSignInAndReconnect: () => void;
  readonly onReconnectTunnel: () => void;
  readonly onDismiss: (() => void) | undefined;
}

function DeviceCode({
  deviceCode,
}: {
  readonly deviceCode: NonNullable<ThreadReconnectCardProps["deviceCode"]>;
}): ReactElement {
  return (
    <div className="space-y-1 py-1">
      <p className="text-xs text-muted-foreground">
        <T>Open this address in the browser and check that the page shows this code.</T>
      </p>
      <p className="font-mono text-lg font-semibold tabular-nums">{deviceCode.userCode}</p>
      <a
        className="block break-all text-xs underline underline-offset-2"
        href={deviceCode.verificationUri}
        target="_blank"
        rel="noreferrer"
      >
        {deviceCode.verificationUri}
      </a>
    </div>
  );
}

/** The reconnect notice a thread raises when its machine's AWS login or tunnel is gone. */
export function threadReconnectBannerItem(
  props: ThreadReconnectCardProps,
  gt: Gt,
): ComposerBannerStackItem {
  const { kind, machineLabel, deviceCode, busy, supported } = props;
  const machine = machineLabel ?? "";
  const aws = kind === "aws-login-expired";
  const title = aws
    ? machineLabel === null
      ? gt`Your AWS login expired`
      : gt`Your AWS login for ${{ machine }} expired`
    : machineLabel === null
      ? gt`The tunnel to the machine dropped`
      : gt`The tunnel to ${{ machine }} dropped`;
  const description = !supported
    ? gt`Reconnect from the Ahrena Code desktop app.`
    : aws
      ? gt`Sign in again and the tunnel comes back. The agent continues once it is back.`
      : gt`Reconnect the tunnel. The agent continues once it is back.`;
  const action = !supported ? null : (
    <Button
      size="sm"
      disabled={busy}
      onClick={aws ? props.onSignInAndReconnect : props.onReconnectTunnel}
    >
      {busy ? <Spinner size="sm" /> : null}
      {aws ? <T>Sign in and reconnect</T> : <T>Reconnect tunnel</T>}
    </Button>
  );
  return {
    id: `thread-reconnect:${kind}`,
    variant: "warning",
    group: "environment",
    icon: <CloudOffIcon />,
    title,
    description,
    ...(deviceCode === null ? {} : { children: <DeviceCode deviceCode={deviceCode} /> }),
    ...(action === null ? {} : { actions: action }),
    ...(props.onDismiss ? { onDismiss: props.onDismiss, dismissLabel: gt`Dismiss` } : {}),
  };
}

/** The same notice on its own, as the thread's banner stack draws it. */
export function ThreadReconnectCard(props: ThreadReconnectCardProps): ReactElement {
  const gt = useGT();
  return <ComposerBannerStack items={[threadReconnectBannerItem(props, gt)]} detached />;
}
