import { TriangleAlertIcon } from "lucide-react";
import { part, plural, T, useGT } from "gt-react";
import { useState, type ReactElement } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import type { SsmImportHost, SsmImportPanel as SsmImportPanelView } from "./connectionsView";

type Gt = ReturnType<typeof useGT>;

function hostLine(host: SsmImportHost, gt: Gt): string {
  const count = host.forwards.length;
  return host.user === null
    ? gt`${plural(
        { count },
        {
          one: part`${{ hostname: host.hostname }} · ${{ count }} port`,
          other: part`${{ hostname: host.hostname }} · ${{ count }} ports`,
        },
      )}`
    : gt`${plural(
        { count },
        {
          one: part`${{ hostname: host.hostname }} · user ${{ user: host.user }} · ${{ count }} port`,
          other: part`${{ hostname: host.hostname }} · user ${{ user: host.user }} · ${{ count }} ports`,
        },
      )}`;
}

function Preview({ host }: { readonly host: SsmImportHost }): ReactElement {
  const gt = useGT();
  const skipped = host.skippedForwards;
  return (
    <div className="space-y-2 rounded-lg border border-border/60 p-3">
      <p className="text-sm font-medium">
        <T>What will be filled in</T>
      </p>
      <p className="font-mono text-xs">{host.hostname}</p>
      {host.user === null ? null : <p className="text-xs">{host.user}</p>}
      <ul className="space-y-0.5 font-mono text-xs tabular-nums">
        {host.forwards.map((forward) => (
          <li key={`${forward.localPort}:${forward.remotePort}`}>
            {forward.localPort} → {forward.remotePort}
          </li>
        ))}
      </ul>
      {skipped === 0 ? null : (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>
            {gt`${plural(
              { count: skipped },
              {
                one: part`${{ count: skipped }} LocalForward line was skipped`,
                other: part`${{ count: skipped }} LocalForward lines were skipped`,
              },
            )}`}
          </AlertTitle>
          <AlertDescription>
            <T>Their format was not recognized. Add those ports by hand.</T>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

export function SsmImportPanel({
  panel,
  onImport,
  onRetry,
  onCancel,
}: {
  readonly panel: SsmImportPanelView;
  readonly onImport: (host: SsmImportHost) => void;
  readonly onRetry: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const gt = useGT();
  const [alias, setAlias] = useState<string | null>(null);
  if (panel.status === "reading") {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground sm:px-4">
        <Spinner />
        <T>Reading ~/.ssh/config…</T>
      </div>
    );
  }
  // Every Host of the file is already a machine or a saved connection: nothing to pick, so say so.
  if (panel.status === "all-shown") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-4">
        <p className="text-sm text-muted-foreground">
          <T>Every host from ~/.ssh/config is already in the list.</T>
        </p>
        <Button size="sm" variant="ghost-muted" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
      </div>
    );
  }
  if (panel.status !== "hosts") {
    const copy =
      panel.status === "no-file"
        ? {
            title: gt`~/.ssh/config not found`,
            description: gt`There is no ~/.ssh/config on this Mac. Add the connection by hand.`,
          }
        : panel.status === "unreadable"
          ? {
              title: gt`Could not read ~/.ssh/config`,
              description: gt`Ahrena Code has no permission to read it. Check the file's permissions.`,
            }
          : {
              title: gt`No usable Host`,
              description: gt`No Host in the file has a managed machine id (i-… or mi-…) as HostName.`,
            };
    return (
      <div className="space-y-2 px-3 py-3 sm:px-4">
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>{copy.title}</AlertTitle>
          <AlertDescription>{copy.description}</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={onRetry}>
              <T>Try again</T>
            </Button>
            <Button size="sm" variant="ghost-muted" onClick={onCancel}>
              <T>Cancel</T>
            </Button>
          </AlertAction>
        </Alert>
      </div>
    );
  }
  const selected = panel.hosts.find((host) => host.alias === alias) ?? null;
  return (
    <div className="space-y-3 px-3 py-3 sm:px-4">
      <p className="text-sm font-medium">
        <T>Import from ~/.ssh/config</T>
      </p>
      <p className="text-xs text-muted-foreground">
        <T>
          Ahrena Code only reads this file and never changes it. Pick a Host to fill in the
          connection.
        </T>
      </p>
      <RadioGroup value={alias ?? ""} onValueChange={(value) => setAlias(String(value))}>
        {panel.hosts.map((host) => (
          <Label key={host.alias} className="items-start">
            <Radio value={host.alias} />
            <span className="flex flex-col">
              <span className="font-medium">{host.alias}</span>
              <span className="text-xs text-muted-foreground">{hostLine(host, gt)}</span>
            </span>
          </Label>
        ))}
      </RadioGroup>
      {selected === null ? null : <Preview host={selected} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={selected === null}
          onClick={() => selected && onImport(selected)}
        >
          <T>Import</T>
        </Button>
        <Button size="sm" variant="ghost-muted" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
      </div>
    </div>
  );
}
