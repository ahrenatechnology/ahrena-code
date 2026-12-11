import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  canHideHostPressureUntilClear,
  type HostPressureHide,
  HostPressureDismissals,
  hideHostPressure,
  shownHostPressureKinds,
} from "@t3tools/client-runtime/host-pressure-dismissals";
import {
  type EnvironmentId,
  type HostPressure,
  type HostPressureAgent,
  type HostPressureKind,
  hostPressureRanking,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, plural, part } from "gt-react";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { memo, useRef } from "react";

import { HostPressureActions } from "./HostPressureActions";
import { HostPressureChart } from "./HostPressureChart";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatBytes } from "../../lib/formatBytes";
import { useServerConfigs, useThreadShell } from "../../state/entities";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useForceStopThread } from "../chat/useForceStopThread";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type GT = ReturnType<typeof useGT>;
type Strained = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly pressure: HostPressure;
  /** Severe kinds this device has not hidden, most actionable first. */
  readonly kinds: ReadonlyArray<HostPressureKind>;
};

const DISMISSALS_KEY = "t3code:host-pressure-dismissals";

/** Only severe pressure earns a warning: a machine that is merely busy is working as intended. */
export const SidebarHostPressureWarning = memo(function SidebarHostPressureWarning() {
  const gt = useGT();
  const popupRef = useRef<HTMLDivElement>(null);
  const configs = useServerConfigs();
  const pressures = useAtomValue(environmentHostPressureAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const [dismissals, setDismissals] = useLocalStorage(DISMISSALS_KEY, [], HostPressureDismissals);
  // A timed hide ends on the minute it is due.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const strained = [...configs].flatMap(([environmentId, config]): ReadonlyArray<Strained> => {
    const pressure = pressures.get(environmentId);
    // A disconnected machine's last sample is stale, not a current warning.
    const connected = presentations.get(environmentId)?.connection.phase === "connected";
    if (!connected || pressure === undefined) return [];
    const kinds = shownHostPressureKinds(dismissals, { environmentId, pressure }, now);
    return kinds.length > 0
      ? [{ environmentId, label: config.environment.label, pressure, kinds }]
      : [];
  });
  const only = strained.length === 1 ? strained[0]! : null;
  if (strained.length === 0) return null;
  // One notice however many machines are strained, so the sidebar never fills with warnings.
  const pillTitle = strained
    .map(
      (entry) =>
        `${entry.label}: ${entry.kinds.map((kind) => kindTitle(gt, kind, null)).join(" · ")}`,
    )
    .join("; ");
  // The click time, not the minute tick, so an hour is a full hour.
  const hide = (choice: HostPressureHide) =>
    setDismissals((current) => hideHostPressure(current, strained, choice, Date.now()));
  const canHideUntilClear = canHideHostPressureUntilClear(strained);
  return (
    <Popover>
      <div className="group/host-pressure relative mx-(--sidebar-row-content-inset) shrink-0">
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  variant="warning-outline"
                  size="sm-multiline"
                  data-host-pressure={strained.map((entry) => entry.environmentId).join(" ")}
                  className="w-full justify-start"
                />
              }
            />
          }
          label={pillTitle}
          align="start"
        >
          <TriangleAlertIcon />
          <span className="mr-5 min-w-0 whitespace-normal text-left text-sm leading-snug">
            {pillTitle}
          </span>
        </SharedTooltipTrigger>
        {/* Same default as mobile's swipe; the popover still offers every duration. */}
        <span className="absolute inset-y-0 right-1 flex items-center ">
          <Button
            variant="ghost-warning"
            size="icon-tiny"
            aria-label={gt`Dismiss notice`}
            onClick={() => hide(canHideUntilClear ? "untilClear" : "hour")}
          >
            <XIcon className="size-3" />
          </Button>
        </span>
      </div>
      <PopoverPopup ref={popupRef} initialFocus={popupRef} side="top" align="start" width="lg">
        {only === null ? (
          <MachinesDetails strained={strained} />
        ) : (
          <>
            <KindExplanations
              environmentId={only.environmentId}
              kinds={only.kinds}
              pressure={only.pressure}
              machineName={only.label}
            />
            <HostPressureActions environmentId={only.environmentId} pressure={only.pressure} />
            <AgentList environmentId={only.environmentId} pressure={only.pressure} />
          </>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-3 border-t border-border pt-3 text-sm">
          <span className="text-muted-foreground">
            <T>Dismiss notice</T>
          </span>
          {canHideUntilClear ? (
            <InlineButton onClick={() => hide("untilClear")}>
              <T>Until it clears</T>
            </InlineButton>
          ) : null}
          <InlineButton onClick={() => hide("hour")}>
            <T>For 1 hour</T>
          </InlineButton>
          <InlineButton onClick={() => hide("tomorrow")}>
            <T>Until tomorrow</T>
          </InlineButton>
        </div>
      </PopoverPopup>
    </Popover>
  );
});

function kindTitle(gt: GT, kind: HostPressureKind, name: string | null): string {
  switch (kind) {
    case "memory":
      return name === null ? gt`Low on memory` : gt`${{ name }} is low on memory`;
    case "disk":
      return name === null
        ? gt`Almost out of disk space`
        : gt`${{ name }} is almost out of disk space`;
    case "cpu":
      return name === null ? gt`CPU pressure` : gt`${{ name }}: CPU pressure`;
    case "io":
      return name === null ? gt`Disk I/O pressure` : gt`${{ name }}: disk I/O pressure`;
  }
}

function kindExplanation(gt: GT, kind: HostPressureKind): string {
  switch (kind) {
    case "memory":
      return gt`Low memory is stalling work. Stop unused memory-heavy agents.`;
    case "disk":
      return gt`Storage is nearly full. Remove unused worktrees or files.`;
    case "cpu":
      return gt`CPU contention is slowing work. Reduce concurrent builds or agents.`;
    case "io":
      return gt`Disk waits are slowing work. Check disk-heavy processes before stopping anything.`;
  }
}

function KindExplanations(props: {
  readonly environmentId: EnvironmentId;
  readonly kinds: ReadonlyArray<HostPressureKind>;
  readonly pressure: HostPressure | null;
  readonly machineName: string | null;
}) {
  const gt = useGT();
  return props.kinds.map((kind, index) => (
    <div key={kind} className={index === 0 ? undefined : "mt-3"}>
      <PopoverTitle>{kindTitle(gt, kind, props.machineName)}</PopoverTitle>
      <p className="mt-1 text-sm font-semibold text-warning-foreground">
        <T>Severe pressure</T>
      </p>
      <p className="mt-2 text-sm leading-relaxed">{kindExplanation(gt, kind)}</p>
      <HostPressureChart
        environmentId={props.environmentId}
        kind={kind}
        series={props.pressure?.telemetry?.find((entry) => entry.kind === kind)}
      />
    </div>
  ));
}

function MachinesDetails(props: { readonly strained: ReadonlyArray<Strained> }) {
  return props.strained.map((entry) => (
    <section
      key={entry.environmentId}
      className="mb-4 border-b border-border pb-4 last:mb-0 last:border-0"
    >
      <KindExplanations
        environmentId={entry.environmentId}
        kinds={entry.kinds}
        pressure={entry.pressure}
        machineName={entry.label}
      />
      <HostPressureActions environmentId={entry.environmentId} pressure={entry.pressure} />
      <AgentList environmentId={entry.environmentId} pressure={entry.pressure} />
    </section>
  ));
}

function AgentList(props: {
  readonly environmentId: EnvironmentId;
  readonly pressure: HostPressure;
}) {
  const rankedBy = hostPressureRanking(props.pressure);
  if (props.pressure.heaviestAgents.length === 0) return null;
  return (
    <details className="mt-3 border-t border-border pt-3">
      <summary className="cursor-pointer text-sm font-medium">
        <T>Agent resource usage</T>
      </summary>
      {props.pressure.io === "severe" ? (
        <p className="mt-2 text-sm">
          <T>Memory usage does not identify the cause of disk I/O waits.</T>
        </p>
      ) : null}
      <ul className="mt-3 flex flex-col gap-3">
        {props.pressure.heaviestAgents.map((agent, index) => (
          <HostPressureAgentRow
            key={agent.threadId ?? `${agent.agent}:${index}`}
            environmentId={props.environmentId}
            agent={agent}
            rankedBy={rankedBy}
          />
        ))}
      </ul>
    </details>
  );
}

/** Memory or cores, whichever the server ranked agents by. */
export function hostPressureAgentUsage(
  gt: GT,
  agent: HostPressureAgent,
  rankedBy: "memory" | "cpu",
): string {
  return rankedBy === "memory" || agent.cpuCores === null
    ? gt`Memory: ${{ usage: formatBytes(agent.memoryBytes) }}`
    : gt`${plural(
        { count: agent.cpuCores },
        {
          one: part`${{ count: agent.cpuCores }} core`,
          other: part`${{ count: agent.cpuCores }} cores`,
        },
      )}`;
}

function HostPressureAgentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly agent: HostPressureAgent;
  readonly rankedBy: "memory" | "cpu";
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const threadId = props.agent.threadId;
  const threadRef = threadId === null ? null : scopeThreadRef(props.environmentId, threadId);
  const thread = useThreadShell(threadRef);
  const forceStop = useForceStopThread(props.environmentId);
  const name =
    thread?.title ??
    (threadId === null ? gt`${{ agent: props.agent.agent }} (shared)` : props.agent.agent);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      {threadRef === null ? (
        <span className="min-w-0 flex-1 truncate">{name}</span>
      ) : (
        <span className="min-w-0 flex-1 truncate">
          <InlineButton
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(threadRef),
              })
            }
          >
            {name}
          </InlineButton>
        </span>
      )}
      <span className="tabular-nums">
        {hostPressureAgentUsage(gt, props.agent, props.rankedBy)}
      </span>
      {threadId !== null && forceStop.canForceStop ? (
        <InlineButton
          disabled={forceStop.stoppingThreadId === threadId}
          onClick={() => void forceStop.forceStopThread(threadId)}
        >
          {forceStop.stoppingThreadId === threadId ? <T>Force stopping...</T> : <T>Force stop</T>}
        </InlineButton>
      ) : null}
    </li>
  );
}
