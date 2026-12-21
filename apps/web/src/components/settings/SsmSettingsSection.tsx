import { part, plural, T, useGT } from "gt-react";
import { useState, type ReactElement } from "react";

import { Button } from "../ui/button";
import { ConfirmConnectionDialog, DisabledReason } from "./ConnectionsParts";
import type {
  SsmConnectionDraft,
  SsmConnectionView,
  SsmImportHost,
  SsmSectionActions,
  SsmSectionView,
} from "./connectionsView";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { draftFromConnection, draftFromImportedHost } from "./SsmSettingsSection.logic";
import { SsmConnectionCard } from "./SsmConnectionCard";
import { SsmConnectionForm } from "./SsmConnectionForm";
import { SsmImportPanel } from "./SsmImportPanel";

interface FormState {
  readonly editingId: string | null;
  readonly initial: SsmConnectionDraft;
  readonly imported: boolean;
}

type Gt = ReturnType<typeof useGT>;

function stopDescription(connection: SsmConnectionView | null, gt: Gt): string {
  const count = connection?.ports.length ?? 0;
  if (count === 0) {
    return gt`The tunnel stops. What runs on the machine keeps running, but you lose access to it from here until you start the tunnel again.`;
  }
  return gt`${plural(
    { count },
    {
      one: part`The ${{ count }} port stops forwarding to this Mac. What runs on the machine keeps running, but you lose access to it from here until you start the tunnel again.`,
      other: part`The ${{ count }} ports stop forwarding to this Mac. What runs on the machine keeps running, but you lose access to it from here until you start the tunnel again.`,
    },
  )}`;
}

const EMPTY_DRAFT: SsmConnectionDraft = {
  name: "",
  kind: "ssh-over-ssm",
  session: "",
  region: "",
  machine: "",
  user: "",
  forwards: [],
  remotePort: "",
  identityFile: null,
};

export function SsmSettingsSection({
  view,
  actions,
}: {
  readonly view: SsmSectionView;
  readonly actions: SsmSectionActions;
}): ReactElement {
  const gt = useGT();
  const [form, setForm] = useState<FormState | null>(null);
  const [importing, setImporting] = useState(false);
  const [stopping, setStopping] = useState<SsmConnectionView | null>(null);
  const [removing, setRemoving] = useState<SsmConnectionView | null>(null);
  const noSession = view.awsSessions.length === 0;
  const defaultRegion = view.awsSessions[0]?.region ?? view.regions[0] ?? "";
  const gateReason = noSession ? gt`Sign in to AWS first, in the section above.` : null;
  const others = view.connections.map((connection) => ({
    id: connection.id,
    name: connection.name,
    localPorts: connection.saved.forwards.map((forward) => forward.localPort),
  }));
  const openImported = (host: SsmImportHost) => {
    setImporting(false);
    setForm({
      editingId: null,
      initial: draftFromImportedHost(host, defaultRegion),
      imported: true,
    });
  };
  const editedConnection = form?.editingId
    ? view.connections.find((connection) => connection.id === form.editingId)
    : undefined;
  const empty = view.connections.length === 0 && view.machines.length === 0 && !view.unreadable;
  const entryButtons = (
    <div className="flex flex-wrap items-center gap-2">
      <DisabledReason reason={gateReason}>
        <Button
          size="sm"
          variant="outline"
          disabled={noSession}
          onClick={() => {
            actions.onOpenImport();
            setImporting(true);
          }}
        >
          <T>Import from ~/.ssh/config</T>
        </Button>
      </DisabledReason>
      <DisabledReason reason={gateReason}>
        <Button
          size="sm"
          variant="outline"
          disabled={noSession}
          onClick={() =>
            setForm({
              editingId: null,
              initial: { ...EMPTY_DRAFT, region: defaultRegion },
              imported: false,
            })
          }
        >
          <T>Add connection</T>
        </Button>
      </DisabledReason>
    </div>
  );
  return (
    <SettingsSection
      id="connections-ssm"
      title={gt`SSM`}
      description={gt`Connections to machines on AWS, opened through AWS Systems Manager. They use the AWS CLI session of the profile you choose, so the AWS CLI v2 must be installed and signed in. You do not need the Session Manager plugin installed.`}
      headerAction={empty || view.unreadable ? null : entryButtons}
    >
      {view.unreadable ? (
        <SettingsRow
          title={gt`Could not read the saved SSM connections. Try again.`}
          control={
            <Button size="sm" variant="outline" onClick={actions.onReload}>
              {gt`Try again`}
            </Button>
          }
        />
      ) : null}
      {empty ? (
        noSession ? (
          <SettingsRow
            title={gt`Sign in to AWS first`}
            description={gt`A connection uses an AWS session. Sign in in the section above.`}
            control={
              <div className="flex flex-wrap items-center gap-2">
                {entryButtons}
                <Button size="sm" variant="outline" onClick={actions.onGoToAws}>
                  <T>Go to AWS</T>
                </Button>
              </div>
            }
          />
        ) : (
          <SettingsRow
            title={gt`No connection yet`}
            description={gt`Add a machine on AWS to open a connection to it, or import a Host from your ~/.ssh/config.`}
            control={entryButtons}
          />
        )
      ) : null}
      {[...view.connections, ...view.machines].map((connection) => (
        <SsmConnectionCard
          key={connection.id}
          connection={connection}
          actions={actions}
          onAskStop={() => setStopping(connection)}
          onAskRemove={() => setRemoving(connection)}
          onEdit={() =>
            setForm({
              editingId: connection.id,
              initial: draftFromConnection(connection),
              imported: false,
            })
          }
        />
      ))}
      {importing ? (
        <SsmImportPanel
          panel={view.importPanel}
          onImport={openImported}
          onRetry={actions.onOpenImport}
          onCancel={() => setImporting(false)}
        />
      ) : null}
      {form ? (
        <SsmConnectionForm
          key={form.editingId ?? "new"}
          editingId={form.editingId}
          initial={form.initial}
          awsSessions={view.awsSessions}
          regions={view.regions}
          others={others}
          showChangesNote={editedConnection?.state === "up"}
          onSearchMachines={view.canSearchMachines ? actions.onSearchMachines : undefined}
          onCancel={() => setForm(null)}
          onSave={async (draft) => {
            const kept = await actions.onSave({
              id: form.editingId,
              draft,
              imported: form.imported,
            });
            if (kept) setForm(null);
            return kept;
          }}
        />
      ) : null}
      <ConfirmConnectionDialog
        open={stopping !== null}
        onOpenChange={(open) => {
          if (!open) setStopping(null);
        }}
        title={gt`Stop the tunnel of ${{ name: stopping?.name ?? "" }}?`}
        description={stopDescription(stopping, gt)}
        cancelLabel={gt`Cancel`}
        confirmLabel={gt`Stop the tunnel`}
        onConfirm={() => {
          if (stopping !== null) actions.onStop(stopping.id);
        }}
      />
      <ConfirmConnectionDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={gt`Remove connection ${{ name: removing?.name ?? "" }}?`}
        description={gt`The tunnel is stopped if it is up, and the connection leaves this computer. Your ~/.ssh/config is not changed.`}
        cancelLabel={gt`Cancel`}
        confirmLabel={gt`Remove connection`}
        onConfirm={() => {
          if (removing !== null) actions.onRemove(removing.id);
        }}
      />
    </SettingsSection>
  );
}
