import { PlusIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useId, useRef, useState, type ReactElement } from "react";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import type {
  SsmAwsSessionOption,
  SsmConnectionDraft,
  SsmMachineSearchView,
} from "./connectionsView";
import { DisabledReason } from "./ConnectionsParts";
import { MAX_SSM_FORWARDS, validateSsmDraft } from "./SsmSettingsSection.logic";

const MAX_LABEL_LENGTH = 64;

export interface SsmFormOthers {
  readonly id: string;
  readonly name: string;
  readonly localPorts: readonly number[];
}

type SearchState = { readonly status: "idle" | "loading" } | SsmMachineSearchView;

function MachineSearchResult({
  search,
  region,
  machine,
  onPick,
  onRetry,
}: {
  readonly search: SearchState;
  readonly region: string;
  readonly machine: string;
  readonly onPick: (id: string) => void;
  readonly onRetry: () => void;
}): ReactElement {
  const gt = useGT();
  const failureSentences = {
    expired: gt`The session expired. Sign in again and search once more.`,
    denied: gt`This session's role is not allowed to list the machines. Type the id, or use a role that is allowed.`,
    "timed-out": gt`AWS took too long to answer. Try again or type the id.`,
    failed: gt`The search did not work. Try again or type the id.`,
  } as const;
  return (
    <div className="space-y-2" aria-live="polite">
      {search.status === "loading" ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner size="sm" tone="muted" />
          {gt`Looking for machines`}
        </p>
      ) : null}
      {search.status === "found" ? (
        <>
          <Select
            value={search.machines.some((entry) => entry.id === machine) ? machine : null}
            onValueChange={(value) => {
              if (value !== null && value !== "") onPick(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Machines found`}>
              <SelectValue>{(value: string | null) => value ?? gt`Pick a machine`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {search.machines.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  <span className="grid">
                    <span>{entry.name ?? entry.id}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {entry.platform === null
                        ? gt`${{ id: entry.id }} · Online`
                        : gt`${{ id: entry.id }} · ${{ platform: entry.platform }} · Online`}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {search.truncated ? (
            <p className="text-xs text-muted-foreground">
              <T>
                The list is incomplete: only part of it is shown. Type the id if you do not find the
                machine.
              </T>
            </p>
          ) : null}
        </>
      ) : null}
      {search.status === "none" ? (
        <Alert variant="info" size="compact">
          <AlertTitle>
            <T>No machines found</T>
          </AlertTitle>
          <AlertDescription>
            {gt`There are no online SSM-managed machines in ${{ region }} for this session. Change the region or the session, or type the id.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {search.status === "failed" ? (
        <Alert variant="error" size="compact">
          <AlertTitle>
            <T>Could not list the machines</T>
          </AlertTitle>
          <AlertDescription>
            <span>{failureSentences[search.reason]}</span>
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              <T>Try again</T>
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function FieldError({ children }: { readonly children: string }): ReactElement {
  return <p className="text-xs text-destructive-foreground">{children}</p>;
}

export function SsmConnectionForm({
  editingId,
  initial,
  awsSessions,
  regions,
  others,
  showChangesNote,
  onSearchMachines,
  onSave,
  onCancel,
}: {
  readonly editingId: string | null;
  readonly initial: SsmConnectionDraft;
  readonly awsSessions: readonly SsmAwsSessionOption[];
  readonly regions: readonly string[];
  readonly others: readonly SsmFormOthers[];
  readonly showChangesNote: boolean;
  /** Absent when the desktop cannot search: the person types the id. */
  readonly onSearchMachines?:
    | ((input: {
        readonly session: string;
        readonly region: string;
      }) => Promise<SsmMachineSearchView>)
    | undefined;
  /** Resolves to whether the connection was kept; the form closes only then. */
  readonly onSave: (draft: SsmConnectionDraft) => Promise<boolean>;
  readonly onCancel: () => void;
}): ReactElement {
  const gt = useGT();
  const fieldId = useId();
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  // A press, a changed session or region, and the form closing each end the answer awaited.
  const searchRun = useRef(0);
  const touch = (key: string) => setTouched(new Set([...touched, key]));
  const patch = (changes: Partial<SsmConnectionDraft>) => setDraft({ ...draft, ...changes });
  const forgetSearch = () => {
    searchRun.current++;
    setSearch({ status: "idle" });
  };
  const runSearch = () => {
    if (onSearchMachines === undefined) return;
    const run = ++searchRun.current;
    setSearch({ status: "loading" });
    const settle = (result: SsmMachineSearchView) => {
      if (searchRun.current === run) setSearch(result);
    };
    void onSearchMachines({ session: draft.session, region: draft.region }).then(settle, () =>
      settle({ status: "failed", reason: "failed" }),
    );
  };
  const sessionOption = awsSessions.find((candidate) => candidate.name === draft.session);
  const validation = validateSsmDraft(draft, others, editingId);
  const isSsh = draft.kind === "ssh-over-ssm";
  const setForward = (index: number, changes: Partial<SsmConnectionDraft["forwards"][number]>) =>
    patch({
      forwards: draft.forwards.map((forward, at) =>
        at === index ? { ...forward, ...changes } : forward,
      ),
    });
  const portError = (
    error: "port" | "duplicate" | { readonly conflict: string } | undefined,
    key: string,
  ): ReactElement | null => {
    if (error === undefined || !touched.has(key)) return null;
    return (
      <FieldError>
        {error === "port"
          ? gt`Enter a port from 1 to 65535`
          : error === "duplicate"
            ? gt`This port is already in the list`
            : gt`This port is already used by ${{ name: error.conflict }}`}
      </FieldError>
    );
  };
  return (
    <form
      className="space-y-3 px-3 py-3 sm:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!validation.valid || saving) return;
        setSaving(true);
        void onSave(draft)
          .catch(() => false)
          .then(() => setSaving(false));
      }}
    >
      <h3 className="text-sm font-semibold">
        {editingId === null ? gt`Add connection` : gt`Edit connection`}
      </h3>
      <div className="grid gap-1.5">
        <Label htmlFor={`${fieldId}-name`}>
          <T>Name</T>
        </Label>
        <Input
          id={`${fieldId}-name`}
          value={draft.name}
          maxLength={MAX_LABEL_LENGTH}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={`${fieldId}-kind`}>
          <T>Type</T>
        </Label>
        <Select
          value={draft.kind}
          onValueChange={(value) => {
            if (value === "ssh-over-ssm" || value === "port-forward") patch({ kind: value });
          }}
        >
          <SelectTrigger id={`${fieldId}-kind`} size="sm" aria-label={gt`Type`}>
            <SelectValue>{isSsh ? gt`SSH over SSM` : gt`Forwarded port`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="ssh-over-ssm">
              <T>SSH over SSM</T>
            </SelectItem>
            <SelectItem value="port-forward">
              <T>Forwarded port</T>
            </SelectItem>
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={`${fieldId}-session`}>
          <T>AWS session</T>
        </Label>
        <Select
          value={draft.session}
          onValueChange={(value) => {
            if (value === null || value === "") return;
            const option = awsSessions.find((candidate) => candidate.name === value);
            patch({ session: value, region: option?.region ?? draft.region });
            forgetSearch();
          }}
        >
          <SelectTrigger id={`${fieldId}-session`} size="sm" aria-label={gt`AWS session`}>
            <SelectValue>{draft.session}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {awsSessions.map((option) => (
              <SelectItem key={option.name} value={option.name}>
                {option.expired ? gt`${{ session: option.name }} (expired)` : option.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={`${fieldId}-region`}>
          <T>Region</T>
        </Label>
        <Select
          value={draft.region}
          onValueChange={(value) => {
            if (value === null || value === "") return;
            patch({ region: value });
            forgetSearch();
          }}
        >
          <SelectTrigger id={`${fieldId}-region`} size="sm" aria-label={gt`Region`}>
            <SelectValue>{draft.region}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {regions.map((region) => (
              <SelectItem key={region} value={region}>
                {region}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="space-y-1">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor={`${fieldId}-machine`}>
              <T>Machine</T>
            </Label>
            {onSearchMachines === undefined ? null : (
              <DisabledReason
                reason={
                  sessionOption?.live === true || draft.session === ""
                    ? null
                    : gt`Sign in to ${{ session: draft.session }} first.`
                }
              >
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={sessionOption?.live !== true || search.status === "loading"}
                  onClick={runSearch}
                >
                  <T>Search machines</T>
                </Button>
              </DisabledReason>
            )}
          </div>
          <Input
            id={`${fieldId}-machine`}
            font="mono"
            value={draft.machine}
            aria-invalid={touched.has("machine") && validation.errors.machine !== undefined}
            onChange={(event) => patch({ machine: event.target.value })}
            onBlur={() => touch("machine")}
          />
        </div>
        <MachineSearchResult
          search={search}
          region={draft.region}
          machine={draft.machine}
          onPick={(id) => patch({ machine: id })}
          onRetry={runSearch}
        />
        <p className="text-xs text-muted-foreground">
          <T>The managed instance id, like i-0a1b2c3d4e5f67890 or mi-0a1b2c3d4e5f67890.</T>
        </p>
        {touched.has("machine") && validation.errors.machine !== undefined ? (
          <FieldError>{gt`Enter the machine id, like i-0a1b2c3d4e5f67890`}</FieldError>
        ) : null}
      </div>
      {isSsh ? (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor={`${fieldId}-user`}>
              <T>SSH user</T>
            </Label>
            <Input
              id={`${fieldId}-user`}
              value={draft.user}
              maxLength={32}
              onChange={(event) => patch({ user: event.target.value })}
            />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">
              <T>Forwarded ports</T>
            </legend>
            <p className="text-xs text-muted-foreground">
              <T>Ports the tunnel forwards from this Mac to the machine.</T>
            </p>
            {draft.forwards.map((forward, index) => {
              const errors = validation.errors.forwards?.[index];
              return (
                // oxlint-disable-next-line react/no-array-index-key -- rows have no identity until saved.
                <div key={index} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Input
                      size="sm"
                      inputMode="numeric"
                      aria-label={gt({ context: "forwarded port, the Mac side" })`On this Mac`}
                      value={forward.localPort}
                      aria-invalid={
                        touched.has(`local:${index}`) && errors?.localPort !== undefined
                      }
                      onChange={(event) => setForward(index, { localPort: event.target.value })}
                      onBlur={() => touch(`local:${index}`)}
                    />
                    <Input
                      size="sm"
                      inputMode="numeric"
                      aria-label={gt`On the machine`}
                      value={forward.remotePort}
                      aria-invalid={
                        touched.has(`remote:${index}`) && errors?.remotePort !== undefined
                      }
                      onChange={(event) => setForward(index, { remotePort: event.target.value })}
                      onBlur={() => touch(`remote:${index}`)}
                    />
                    <Input
                      size="sm"
                      aria-label={gt`What it is (optional)`}
                      value={forward.label}
                      maxLength={MAX_LABEL_LENGTH}
                      onChange={(event) => setForward(index, { label: event.target.value })}
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Remove port ${{ n: index + 1 }}`}
                      onClick={() =>
                        patch({ forwards: draft.forwards.filter((_, at) => at !== index) })
                      }
                    >
                      <XIcon />
                    </Button>
                  </div>
                  {portError(errors?.localPort, `local:${index}`)}
                  {portError(errors?.remotePort, `remote:${index}`)}
                </div>
              );
            })}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={draft.forwards.length >= MAX_SSM_FORWARDS}
              onClick={() =>
                patch({
                  forwards: [...draft.forwards, { localPort: "", remotePort: "", label: "" }],
                })
              }
            >
              <PlusIcon />
              <T>Add port</T>
            </Button>
          </fieldset>
        </>
      ) : (
        <div className="space-y-1">
          <div className="grid gap-1.5">
            <Label htmlFor={`${fieldId}-remote-port`}>
              <T>Machine port</T>
            </Label>
            <Input
              id={`${fieldId}-remote-port`}
              inputMode="numeric"
              value={draft.remotePort}
              aria-invalid={touched.has("remotePort") && validation.errors.remotePort !== undefined}
              onChange={(event) => patch({ remotePort: event.target.value })}
              onBlur={() => touch("remotePort")}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            <T>This Mac uses a free port; it shows when the tunnel is up.</T>
          </p>
          {portError(validation.errors.remotePort, "remotePort")}
        </div>
      )}
      {showChangesNote ? (
        <p className="text-xs text-muted-foreground">
          <T>Changes apply the next time the tunnel comes up.</T>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!validation.valid || saving}>
          <T>Save</T>
        </Button>
        <Button type="button" size="sm" variant="ghost-muted" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
      </div>
    </form>
  );
}
