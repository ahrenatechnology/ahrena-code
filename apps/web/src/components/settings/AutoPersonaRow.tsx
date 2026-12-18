import type { AutoPersona } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Phase 1 offers three personas; `custom` waits for its own text and is not a choice yet. */
const OFFERED_PERSONAS = [
  "neutral",
  "product",
  "delivery",
] as const satisfies readonly AutoPersona[];
type OfferedPersona = (typeof OFFERED_PERSONAS)[number];

const PERSONA_LABELS: Record<OfferedPersona, string> = {
  neutral: msg("Neutral"),
  product: msg("Product Manager"),
  delivery: msg("Tech Lead"),
};

/** A value outside the offered three acts as `neutral`, as the server does for `custom`. */
function offeredPersona(value: AutoPersona): OfferedPersona {
  return OFFERED_PERSONAS.find((persona) => persona === value) ?? "neutral";
}

/** `value` is `null` when the selected environments disagree. */
export function AutoPersonaRow({
  value,
  onValueChange,
}: {
  readonly value: AutoPersona | null;
  readonly onValueChange: (persona: OfferedPersona) => void;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const shown = value === null ? null : offeredPersona(value);
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("auto-persona")}
      settingKeys={["autoPersona"]}
      description={gt`Changes how Auto talks and which specialist new work enters through. Applies to every client of this server. On Claude, the voice changes in a new or reopened chat.`}
      control={
        <Select
          value={shown}
          onValueChange={(persona) => {
            if (persona !== null && persona !== shown) onValueChange(persona);
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Auto persona`}>
            <SelectValue>
              {(persona: OfferedPersona | null) =>
                persona === null ? gt`Mixed` : m(PERSONA_LABELS[persona])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {OFFERED_PERSONAS.map((persona) => (
              <SelectItem key={persona} hideIndicator value={persona}>
                {m(PERSONA_LABELS[persona])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
