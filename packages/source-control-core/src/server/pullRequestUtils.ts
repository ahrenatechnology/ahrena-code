import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export function trimOptionalString(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export function isCommitSha(value: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(value);
}

/** Normalize host timestamps to UTC for cross-host string sorting. */
export function toIsoUtc(value: string): string {
  return Option.match(DateTime.make(value), { onNone: () => value, onSome: DateTime.formatIso });
}

export function normalizeRefName(refName: string): string {
  return refName.replace(/^refs\/heads\//, "");
}

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}

/** A date-only upper bound covers its whole day, as a host's `updated:<=` qualifier reads it. */
export const updatedBoundMillis = (bound: string, end: boolean) =>
  Date.parse(
    /^\d{4}-\d{2}-\d{2}$/.test(bound) ? `${bound}T${end ? "23:59:59.999" : "00:00:00"}Z` : bound,
  );

/** Whether a host timestamp falls in the `updatedSince`/`updatedUntil` range; no bound passes. */
export function withinUpdatedRange(
  timestamp: string,
  range: { readonly updatedSince?: string | undefined; readonly updatedUntil?: string | undefined },
): boolean {
  const at = Date.parse(timestamp);
  if (Number.isNaN(at)) return range.updatedSince === undefined && range.updatedUntil === undefined;
  return (
    (range.updatedSince === undefined || at >= updatedBoundMillis(range.updatedSince, false)) &&
    (range.updatedUntil === undefined || at <= updatedBoundMillis(range.updatedUntil, true))
  );
}
