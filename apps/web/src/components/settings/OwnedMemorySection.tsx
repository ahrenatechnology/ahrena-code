import { MemoryStorage } from "./MemoryStorage";
import { useNavigate } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  type EnvironmentId,
  type OwnedMemoryStatus,
  type OwnedMemoryMode,
} from "@t3tools/contracts";
import { Cause, Effect, Option, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { useContext, useId, useLayoutEffect, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { RelativeTime } from "../RelativeTime";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { observeMemory, type MemoryControls } from "./ServicesSettingsPanel.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

const reasons = {
  runtime_unavailable: msg("The memory service is unavailable."),
  start_failed: msg("The memory service could not start."),
  restart_limit: msg("The restart limit was reached."),
  storage_unavailable: msg("Memory storage is unavailable."),
};
type Reason = keyof typeof reasons;

const mutations = {
  restart: msg("Restart"),
  disable: msg({ context: "Ahrena memory" })`Turn off`,
  enable: msg("Turn back on"),
};
type Mutation = keyof typeof mutations;
const restartCauses = {
  process_exited: msg("The process exited and an automatic restart began."),
  restart_limit: msg("The process exited at the restart limit and restarts stopped."),
  start_failed: msg("The automatic restart failed to start memory and stopped."),
};
type RestartHistory = NonNullable<OwnedMemoryStatus["restartHistory"]>;
const rejections = {
  mode: msg("Could not change memory access."),
  restart: msg("Could not restart memory."),
  disable: msg("Could not turn off memory."),
  enable: msg("Could not turn memory back on."),
};

const statuses = {
  ready: msg({ context: "Ahrena memory" })`Running`,
  unavailable: msg({ context: "Ahrena memory" })`Failed`,
  disabled: msg({ context: "Ahrena memory" })`Off`,
  starting: msg("Starting…"),
  restarting: msg("Restarting…"),
  disabling: msg("Turning off…"),
  enabling: msg("Turning back on…"),
};

export type OwnedMemoryView =
  | { state: "noEnvironment" | "loading" | "denied" }
  | { state: "readFailed"; rejected?: { action: Mutation | "mode" }; refresh: () => void }
  | { state: "unsupported" | "unknown"; refresh: () => void }
  | {
      state: keyof typeof statuses;
      restartCount: number | null;
      restartHistory?: RestartHistory;
      enabled?: boolean;
      mode?: OwnedMemoryMode;
      saveMode?: (mode: OwnedMemoryMode, confirmed?: boolean) => "confirm" | undefined;
      restarted?: boolean;
      reason?: Reason | null;
      rejected?: { action: Mutation | "mode"; reason?: Reason | null };
      actions: Partial<Record<Mutation, () => void>>;
      refresh: () => void;
    };

const modeLabels = {
  protected: msg({ context: "Ahrena memory" })`Protected`,
  shared: msg({ context: "Ahrena memory" })`Shared`,
  disabled: msg({ context: "Ahrena memory" })`Disabled`,
};

function MemoryAccess({
  mode,
  save,
}: {
  mode: OwnedMemoryMode;
  save?: (next: OwnedMemoryMode, confirmed?: boolean) => "confirm" | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [choice, choose] = useState(mode);
  const [confirming, confirm] = useState(false);
  const warning = gt`Any provider may receive project memory, even when Ahrena cannot block tool calls in advance. External tools may receive it too. Changing access later cannot undo previous disclosures.`;
  const descriptions = {
    protected: gt`Default. Only providers whose tool calls Ahrena can block in advance may read project memory.`,
    shared: warning,
    disabled: gt`Blocks new access and keeps saved data.`,
  };
  const title = gt`Memory access`;
  if (!save) return <SettingsRow title={title} control={m(modeLabels[mode])} />;
  return (
    <div className="text-sm">
      <SettingsRow title={title} control={m(modeLabels[mode])} />
      <div className="space-y-3 px-4 pb-3">
        <RadioGroup
          aria-label={title}
          value={choice}
          onValueChange={(value) => {
            if (value === "protected" || value === "shared" || value === "disabled") choose(value);
          }}
        >
          {(["protected", "shared", "disabled"] as const).map((level) => (
            <label key={level} className="flex cursor-pointer items-start gap-3">
              <Radio
                value={level}
                aria-label={m(modeLabels[level])}
                aria-describedby={`memory-${level}`}
              />
              <span>
                {m(modeLabels[level])}
                <span id={`memory-${level}`} className="block text-xs text-muted-foreground">
                  {descriptions[level]}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
        <p className="text-xs text-muted-foreground">{gt`Changes affect future access in this environment. Memory may be briefly unavailable during restart.`}</p>
        <Button
          size="sm"
          ref={restoreFocus}
          disabled={choice === mode}
          onClick={() => {
            if (save(choice) === "confirm") confirm(true);
          }}
        >{gt`Save`}</Button>
        <AlertDialog
          open={confirming}
          onOpenChange={(open) => {
            confirm(open);
            if (!open) choose(mode);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt`Share project memory?`}</AlertDialogTitle>
              <AlertDialogDescription>{warning}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose
                render={<Button variant="outline" />}
              >{gt`Cancel`}</AlertDialogClose>
              <Button
                onClick={() => {
                  confirm(false);
                  save("shared", true);
                }}
              >{gt`Share memory`}</Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </div>
    </div>
  );
}

function RestartHistoryList({ entries }: { entries: RestartHistory }) {
  const gt = useGT();
  const m = useMessages();
  const label = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (entries.length === 0) return null;
  return (
    <div className="space-y-2 px-4 py-3 text-sm">
      <h4 id={label} className="font-medium">{gt`Restart history`}</h4>
      <ul aria-labelledby={label} className="space-y-2">
        {entries.toReversed().map(({ at, cause }) => {
          const exact = formatDateTimeTimestamp(at, timestampFormat);
          return (
            <li key={`${at}-${cause}`} className="flex flex-col gap-x-4 sm:flex-row">
              <SharedTooltipTrigger
                render={
                  <time
                    dateTime={at}
                    tabIndex={0}
                    className="shrink-0 text-muted-foreground tabular-nums sm:w-28"
                  />
                }
                label={exact}
              >
                <RelativeTime timestamp={at} />
                <span className="sr-only">, {exact}, </span>
              </SharedTooltipTrigger>
              <span className="wrap-anywhere">{m(restartCauses[cause])}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function restoreFocus(button: HTMLButtonElement | null) {
  if (!button) return;
  const section = button.closest("section");
  const panel = section?.parentElement;
  const owner = button.ownerDocument;
  return () => {
    if (owner.activeElement !== button || !section) return;
    queueMicrotask(() => {
      if (owner.activeElement !== owner.body) return;
      if (!section.isConnected) {
        panel?.querySelector<HTMLElement>("#ahrena-memory [data-memory-heading]")?.focus();
        return;
      }
      const next = section.querySelector<HTMLElement>("[data-memory-heading]");
      const primary = section.querySelector<HTMLElement>("[data-memory-primary]");
      (primary ?? next)?.focus();
    });
  };
}

export function OwnedMemorySection({ view }: { view: OwnedMemoryView }): React.JSX.Element {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const locale = useFormattingLocale();
  const heading = useId();
  const statusLabel = useId();
  const countLabel = useId();
  const countDescription = useId();
  const confirmed = "restartCount" in view ? view : null;
  const busy = confirmed && !["ready", "disabled", "unavailable"].includes(confirmed.state);

  const off =
    confirmed?.enabled === false || view.state === "disabled" || view.state === "enabling";
  const choices: Mutation[] = off ? ["enable"] : ["restart", "disable"];
  const readOnly = confirmed && !busy && !choices.some((action) => confirmed.actions[action]);
  const message = {
    noEnvironment: gt`Select an environment to check memory.`,
    loading: gt`Checking memory…`,
    denied: gt`You don't have permission to view memory in this environment.`,
    unsupported: gt`Ahrena memory is not available in this environment.`,
    readFailed: gt`Could not check memory in this environment.`,
    unknown: gt`Could not confirm the result. Check the status before trying again.`,
  };
  const rejected = confirmed?.rejected;
  const reason = rejected?.reason ?? (confirmed?.state === "unavailable" ? confirmed.reason : null);
  const safeReason = reason && Object.hasOwn(reasons, reason) ? m(reasons[reason]) : null;
  const alert = view.state === "readFailed" || view.state === "unknown" || view.state === "denied";
  return (
    <SettingsSection
      id="ahrena-memory"
      aria-labelledby={heading}
      title={<span id={heading} data-memory-heading="" tabIndex={-1}>{gt`Ahrena memory`}</span>}
      description={
        view.state === "denied"
          ? null
          : gt`Changes apply to all clients connected to this environment.`
      }
    >
      {"restartCount" in view ? (
        <>
          <SettingsRow
            title={<span id={statusLabel}>{gt({ context: "Ahrena memory" })`Status`}</span>}
            control={
              <span role="status" aria-labelledby={statusLabel} className="text-sm">
                {m(statuses[view.state])}
              </span>
            }
          />
          <SettingsRow
            title={<span id={countLabel}>{gt`Restarts`}</span>}
            description={
              <span
                id={countDescription}
              >{gt`Counts automatic restart attempts. The count resets to zero when you restart memory manually.`}</span>
            }
            control={
              <span
                role="group"
                aria-labelledby={countLabel}
                aria-describedby={countDescription}
                className="text-sm tabular-nums"
              >
                {view.restartCount === null
                  ? gt`Unavailable`
                  : new Intl.NumberFormat(locale).format(view.restartCount)}
              </span>
            }
          />
          {view.restartHistory ? <RestartHistoryList entries={view.restartHistory} /> : null}
          {view.mode ? (
            <MemoryAccess
              key={view.mode}
              mode={view.mode}
              {...(view.saveMode && { save: view.saveMode })}
            />
          ) : null}
          {view.restarted && view.state === "ready" ? (
            <p role="status" className="px-4 py-2 text-sm">{gt`Memory restarted.`}</p>
          ) : null}
          {rejected || view.state === "unavailable" ? (
            <div role="alert" className="px-4 py-3 text-sm wrap-anywhere text-destructive">
              {rejected ? m(rejections[rejected.action]) : null}{" "}
              {safeReason ?? (view.state === "unavailable" ? gt`Reason unavailable.` : null)}
            </div>
          ) : null}
        </>
      ) : (
        <div role={alert ? "alert" : "status"} className="px-4 py-3 text-sm">
          {view.state === "readFailed" && view.rejected ? (
            <>{m(rejections[view.rejected.action])} </>
          ) : null}
          {message[view.state]}
        </div>
      )}
      {view.state === "noEnvironment" ? (
        <div className="px-4 py-3">
          <Button
            size="sm"
            onClick={() => void navigate({ to: "/settings/connections" })}
          >{gt`Open Environments`}</Button>
        </div>
      ) : null}
      {"refresh" in view ? (
        <div className="space-y-2 px-4 py-3">
          {confirmed && (!readOnly || off) ? (
            <p className="text-xs text-muted-foreground">
              {off ? gt`Saved data was kept.` : gt`Turning off memory keeps saved data.`}
            </p>
          ) : null}
          {readOnly ? (
            <p className="text-xs text-muted-foreground">{gt`Read only. You don't have permission to change memory.`}</p>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {confirmed && !readOnly ? (
              choices.map((action) => {
                const perform = confirmed.actions[action];
                if (!perform) return null;
                return (
                  <Button
                    key={action}
                    ref={restoreFocus}
                    size="sm"
                    variant="outline"
                    data-memory-primary={action === "disable" ? undefined : ""}
                    aria-disabled={busy || undefined}
                    onClick={busy ? undefined : () => perform()}
                  >
                    <span className="whitespace-normal wrap-anywhere">{m(mutations[action])}</span>
                  </Button>
                );
              })
            ) : (
              <Button ref={restoreFocus} size="sm" variant="outline" onClick={() => view.refresh()}>
                {view.state === "unknown"
                  ? gt`Check status`
                  : view.state === "readFailed"
                    ? gt`Try again`
                    : gt`Refresh`}
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
}

/** Memory controls live in the Memory modal; Integrations only leads there. */
export function ServicesSettingsPanel(): React.JSX.Element {
  return (
    <SettingsPageContainer>
      <MemoryModalEntry />
    </SettingsPageContainer>
  );
}

export function MemoryModalEntry(): React.JSX.Element {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <SettingsSection id="ahrena-memory" title={gt`Ahrena memory`}>
      <SettingsRow
        title={gt`Memory settings`}
        description={gt`Access, restarts and storage are in Memory.`}
        control={
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/memory", search: { section: "settings" } })}
          >{gt`Open memory settings`}</Button>
        }
      />
    </SettingsSection>
  );
}

/** The service state as Memory's navigation shows it. */
export function useMemoryServiceLabel(): (state: OwnedMemoryStatus["state"]) => string {
  const m = useMessages();
  return (state) =>
    m(
      {
        ready: statuses.ready,
        unavailable: statuses.unavailable,
        disabled: statuses.disabled,
        starting: statuses.starting,
        restarting: statuses.restarting,
      }[state],
    );
}

export function ServicesSettingsContent({
  environments,
  machine,
}: {
  environments: readonly { environmentId: EnvironmentId; connection: { phase: string } }[];
  machine: string | undefined;
}): React.JSX.Element {
  const selected = environments.find((entry) => entry.environmentId === machine);
  return (
    <SettingsPageContainer>
      {selected ? (
        <EnvironmentMemory
          key={selected.environmentId}
          environmentId={selected.environmentId}
          connected={selected.connection.phase === "connected"}
        />
      ) : (
        <OwnedMemorySection view={{ state: "noEnvironment" }} />
      )}
      {selected?.connection.phase === "connected" && (
        <MemoryStorage environmentId={selected.environmentId} />
      )}
    </SettingsPageContainer>
  );
}

const commandOptions = { reportFailure: false, reportDefect: false };
const deniedByServer = (cause: Cause.Cause<unknown>) =>
  Option.exists(Cause.findErrorOption(cause), Schema.is(EnvironmentAuthorizationError));

function mutationStatus(result: AtomCommandResult<OwnedMemoryStatus, unknown>) {
  if (result._tag === "Success") return result.value;
  if (deniedByServer(result.cause)) return "rejected" as const;
  throw new Error("Unconfirmed memory change");
}

function EnvironmentMemory({
  environmentId,
  connected,
}: {
  environmentId: EnvironmentId;
  connected: boolean;
}) {
  const registry = useContext(RegistryContext);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationReadScope);
  const canRestart = useAtomValue(
    serverEnvironment.restartOwnedMemory.permissionAtom(environmentId),
  );
  const canToggle = useAtomValue(
    serverEnvironment.setOwnedMemoryEnabled.permissionAtom(environmentId),
  );
  const runRestart = useAtomCommand(serverEnvironment.restartOwnedMemory, commandOptions);
  const setEnabled = useAtomCommand(serverEnvironment.setOwnedMemoryEnabled, commandOptions);
  const retry = useAtomCommand(environmentCatalog.retryNow, commandOptions);

  const read = useStableCallback<[], ReturnType<MemoryControls["read"]>>(async () => {
    if (!canRead || !connected) return "denied";
    const query = serverEnvironment.ownedMemoryStatus({ environmentId, input: {} });
    registry.refresh(query);
    const result = await Effect.runPromiseExit(
      AtomRegistry.getResult(registry, query, { suspendOnWaiting: true }).pipe(
        Effect.timeout("10 seconds"),
      ),
    );
    if (result._tag === "Success") return result.value;
    if (deniedByServer(result.cause)) return "denied";
    throw new Error("Memory status unavailable");
  });
  const restart = useStableCallback(async () =>
    mutationStatus(await runRestart({ environmentId, input: {} })),
  );
  const disable = useStableCallback(async () =>
    mutationStatus(await setEnabled({ environmentId, input: { enabled: false } })),
  );
  const enable = useStableCallback(async () =>
    mutationStatus(await setEnabled({ environmentId, input: { enabled: true } })),
  );

  const setMode = useStableCallback(async (mode: OwnedMemoryMode) =>
    mutationStatus(
      await setEnabled({ environmentId, input: { enabled: mode !== "disabled", mode } }),
    ),
  );
  const controls: MemorySource = denied
    ? "denied"
    : !connected
      ? { disconnected: true, refresh: () => void retry(environmentId) }
      : !canRead
        ? "loading"
        : {
            read,
            ...(canToggle && { setMode }),
            actions: { ...(canRestart && { restart }), ...(canToggle && { disable, enable }) },
          };
  return <OwnedMemoryState environmentId={environmentId} controls={controls} />;
}

type MemorySource =
  | MemoryControls
  | "loading"
  | "denied"
  | { disconnected: true; refresh: () => void };

export function OwnedMemoryState({
  environmentId,
  controls,
}: {
  environmentId: string;
  controls: MemorySource;
}): React.JSX.Element {
  if (typeof controls === "string") return <OwnedMemorySection view={{ state: controls }} />;
  if ("disconnected" in controls)
    return <OwnedMemorySection view={{ state: "readFailed", refresh: controls.refresh }} />;
  return <ObservedMemory key={environmentId} controls={controls} />;
}

function ObservedMemory({ controls }: { controls: MemoryControls }) {
  const {
    read,
    setMode,
    actions: { restart, disable, enable },
  } = controls;
  const [result, setResult] = useState<{ source: MemoryControls; view: OwnedMemoryView }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Detach stale environment commands before the next browser event.
  useLayoutEffect(() => {
    const source = {
      read,
      ...(setMode && { setMode }),
      actions: {
        ...(restart && { restart }),
        ...(disable && { disable }),
        ...(enable && { enable }),
      },
    };
    return observeMemory(source, (view) => setResult({ source, view }));
  }, [read, restart, disable, enable, setMode]);
  const previous = result?.source;
  const matches =
    previous?.read === read &&
    previous.setMode === setMode &&
    previous.actions.restart === restart &&
    previous.actions.disable === disable &&
    previous.actions.enable === enable;
  return <OwnedMemorySection view={result && matches ? result.view : { state: "loading" }} />;
}
