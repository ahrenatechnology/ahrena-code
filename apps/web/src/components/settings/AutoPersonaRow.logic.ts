import type { AutoPersona } from "@t3tools/contracts";

/** Phase 1 offers three personas; `custom` waits for its own text and is not a choice yet. */
export const OFFERED_PERSONAS = [
  "neutral",
  "product",
  "delivery",
] as const satisfies readonly AutoPersona[];
export type OfferedPersona = (typeof OFFERED_PERSONAS)[number];

/** A value outside the offered three acts as `neutral`, as the server does for `custom`. */
export function offeredPersona(value: AutoPersona): OfferedPersona {
  return OFFERED_PERSONAS.find((persona) => persona === value) ?? "neutral";
}
