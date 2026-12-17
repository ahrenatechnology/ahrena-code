export interface WheelScrollInput {
  deltaX: number;
  deltaY: number;
  ctrlKey: boolean;
  metaKey: boolean;
  scrollWidth: number;
  clientWidth: number;
}

/** Sideways distance a wheel event should scroll the strip, or null to leave the event alone. */
export function workspaceTabsWheelScrollDelta(input: WheelScrollInput): number | null {
  if (input.ctrlKey || input.metaKey) return null;
  if (input.scrollWidth <= input.clientWidth) return null;
  if (Math.abs(input.deltaY) <= Math.abs(input.deltaX)) return null;
  return input.deltaY;
}
