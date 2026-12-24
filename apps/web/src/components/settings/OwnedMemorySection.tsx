import { useNavigate } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  type EnvironmentId,
  type OwnedMemoryStatus,
} from "@t3tools/contracts";
import { Cause, Effect, Option, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { useContext, useId, useLayoutEffect, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";
import { observeMemory, type MemoryControls } from "./ServicesSettingsPanel.logic";
import { useSettingsScope } from "./SettingsScopeContext";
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
const rejections = {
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
  | { state: "readFailed"; rejected?: { action: Mutation }; refresh: () => void }
  | { state: "unsupported" | "unknown"; refresh: () => void }
  | {
      state: keyof typeof statuses;
      restartCount: number | null;
      enabled?: boolean;
      restarted?: boolean;
      reason?: Reason | null;
      rejected?: { action: Mutation; reason?: Reason | null };
      actions: Partial<Record<Mutation, () => void>>;
      refresh: () => void;
    };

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
  const readOnly = confirmed && !choices.some((action) => confirmed.actions[action]);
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

export function ServicesSettingsPanel(): React.JSX.Element {
  const { environments, search } = useSettingsScope();
  return <ServicesSettingsContent environments={environments} machine={search.machine} />;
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

  const controls: MemorySource = denied
    ? "denied"
    : !connected
      ? { disconnected: true, refresh: () => void retry(environmentId) }
      : !canRead
        ? "loading"
        : {
            read,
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
    actions: { restart, disable, enable },
  } = controls;
  const [result, setResult] = useState<{ source: MemoryControls; view: OwnedMemoryView }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Detach stale environment commands before the next browser event.
  useLayoutEffect(() => {
    const source = {
      read,
      actions: {
        ...(restart && { restart }),
        ...(disable && { disable }),
        ...(enable && { enable }),
      },
    };
    return observeMemory(source, (view) => setResult({ source, view }));
  }, [read, restart, disable, enable]);
  const previous = result?.source;
  const matches =
    previous?.read === read &&
    previous.actions.restart === restart &&
    previous.actions.disable === disable &&
    previous.actions.enable === enable;
  return <OwnedMemorySection view={result && matches ? result.view : { state: "loading" }} />;
}
