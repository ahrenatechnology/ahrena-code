import { getMessages, mSource, onLocaleChange, type M, type Msg } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

let resolver: M = mSource;

function refreshResolver(): void {
  void getMessages().then((next) => {
    resolver = next;
  });
}

/** Keeps `m` on the language on screen; the app calls this once at start. Returns the stop. */
export function startMessageResolver(): () => void {
  refreshResolver();
  return onLocaleChange(refreshResolver);
}

/**
 * Resolves a `msg()` message in the language on screen, at call time. For code outside React
 * (toasts, stores, plans). Components use `useMessages()` so they re-render on a switch.
 * The source language until `startMessageResolver` has run, which is all a unit test gets.
 */
export const m = ((message, values) => resolver(message, values)) as M;
