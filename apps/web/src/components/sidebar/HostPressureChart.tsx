import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId, HostPressureKind, HostPressureSeries } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { formatBytes } from "../../lib/formatBytes";

export function HostPressureChart(props: {
  readonly kind: HostPressureKind;
  readonly environmentId: EnvironmentId;
  readonly series: HostPressureSeries | undefined;
}) {
  const gt = useGT();
  const clientNow = useNowSecond();
  const now = toServerClock(props.environmentId, clientNow);
  const clockOffset = now - clientNow;
  const series = props.series;
  const points = series?.points ?? [];
  const last = points.at(-1);
  const stale = last !== undefined && now - last.at > 30_000;
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]));
  const metric = series?.metric;
  const label =
    metric === "cpu-wait"
      ? gt`CPU wait time (60-second average)`
      : metric === "cpu-load"
        ? gt`Load per CPU (1-minute average, not utilization)`
        : metric === "memory-wait"
          ? gt`Memory full-stall time (10-second average)`
          : metric === "agent-memory-wait"
            ? gt`Agent group memory full-stall time (10-second average)`
            : metric === "memory-level"
              ? gt`System memory pressure level (1 normal, 2 warning, 4 critical)`
              : metric === "io-wait"
                ? gt`Disk I/O full-stall time (60-second average)`
                : gt`Free disk space on the affected storage volume`;
  const format = (value: number) =>
    metric === "disk-free"
      ? formatBytes(value)
      : metric === "cpu-load"
        ? gt`${{ value: value.toFixed(2) }} load/CPU`
        : metric === "memory-level"
          ? gt`Level ${{ value }}`
          : gt`${{ value: value.toFixed(1) }}% stalled time`;
  const start = points[0]?.at ?? 0;
  const end = last?.at ?? start;
  const maximum = Math.max(1, series?.threshold ?? 0, ...values) * 1.15;
  const x = (at: number) => 8 + ((at - start) / Math.max(1, end - start)) * 284;
  const y = (value: number) => 92 - (value / maximum) * 80;
  const path = points
    .map((point, index) => {
      if (point.value === null) return "";
      const before = points[index - 1];
      const connected =
        before !== undefined && before.value !== null && point.at - before.at <= 15_000;
      return connected && metric === "memory-level"
        ? `H${x(point.at)} V${y(point.value)}`
        : `${connected ? "L" : "M"}${x(point.at)},${y(point.value)}`;
    })
    .join(" ");
  const summary =
    last?.value == null
      ? gt`Current measurement unavailable`
      : stale
        ? gt`Last measurement: ${{ value: format(last.value) }}`
        : gt`Current measurement: ${{ value: format(last.value) }}`;
  return (
    <figure className="mt-3 rounded-md border border-border bg-background p-3 text-sm">
      {series === undefined || points.length === 0 ? (
        <p>
          <T>Telemetry unavailable.</T>
        </p>
      ) : (
        <>
          <figcaption className="font-medium">{label}</figcaption>
          <p className="mt-1 font-semibold tabular-nums">{summary}</p>
          {stale ? (
            <p className="mt-1">
              <T>Stale data. Current conditions are unknown.</T>
            </p>
          ) : null}
          {last?.value === null ? (
            <p className="mt-1">
              <T>Latest reading unavailable.</T>
            </p>
          ) : null}
          {values.length < 2 ? (
            <p className="mt-2">
              <T>Waiting for more samples.</T>
            </p>
          ) : (
            <>
              <svg
                viewBox="0 0 300 104"
                className="mt-2 w-full text-warning-foreground"
                role="img"
                aria-label={gt`${{ metric: label }}. ${{ current: summary }}. Observed range: ${{ low: format(Math.min(...values)) }} to ${{ high: format(Math.max(...values)) }}. Dashed line: severe entry threshold ${{ threshold: format(series.threshold) }}.`}
              >
                <path
                  d={`M8,${y(series.threshold)} H292`}
                  stroke="currentColor"
                  strokeDasharray="5 4"
                  fill="none"
                />
                <path d={path} stroke="currentColor" strokeWidth="2" fill="none" />
                {points.map((point) =>
                  point.value === null ? null : (
                    <circle
                      key={point.at}
                      cx={x(point.at)}
                      cy={y(point.value)}
                      r="2"
                      fill="currentColor"
                    />
                  ),
                )}
              </svg>
              <p className="flex flex-wrap justify-between gap-2 text-xs tabular-nums">
                <span>{new Date(start - clockOffset).toLocaleTimeString()}</span>
                <span>{new Date(end - clockOffset).toLocaleTimeString()}</span>
              </p>
            </>
          )}
          <p className="mt-1">
            {props.kind === "disk"
              ? gt`Threshold (dashed): below ${{ threshold: format(series.threshold) }}.`
              : gt`Threshold (dashed): at or above ${{ threshold: format(series.threshold) }}.`}
          </p>
        </>
      )}
    </figure>
  );
}
