import { useGT } from "gt-react";
import type { ReactElement } from "react";

import { useCommitOnBlur } from "~/hooks/useCommitOnBlur";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon } from "../ui/input-group";

const COUNTER_LEAD = 8;

/** `value` is `null` when the selected environments disagree. */
export function AutoDisplayNameField({
  value,
  maxLength,
  onValueChange,
}: {
  readonly value: string | null;
  readonly maxLength: number;
  readonly onValueChange: (name: string) => void;
}): ReactElement {
  const gt = useGT();
  const shown = value ?? "";
  const field = useCommitOnBlur(shown, (raw) => {
    const name = raw.trim();
    if (value === null || name !== shown.trim()) onValueChange(name);
  });
  return (
    <InputGroup className="w-full sm:w-72">
      <Input
        {...field}
        size="sm"
        maxLength={maxLength}
        spellCheck={false}
        aria-label={gt`Auto name`}
        placeholder={value === null ? gt`Mixed` : gt`Ahrena Auto`}
      />
      {field.value.length >= maxLength - COUNTER_LEAD ? (
        <InputGroupAddon align="inline-end">
          <span className="text-xs text-muted-foreground tabular-nums">
            {`${field.value.length}/${maxLength}`}
          </span>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}
