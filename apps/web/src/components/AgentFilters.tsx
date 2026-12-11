import {
  agentFilterOptions,
  EMPTY_AGENT_FILTERS,
  FRAMEWORK_AGENTS,
  hasAgentFilters,
  type AgentFilters as Filters,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Button } from "./ui/button";
import { Popover, PopoverTrigger, PopoverPopup } from "./ui/popover";
import { Checkbox } from "./ui/checkbox";

export function AgentFilters({
  value,
  onChange,
}: {
  value: Filters;
  onChange: (filters: Filters) => void;
}) {
  const gt = useGT();
  const options = agentFilterOptions(FRAMEWORK_AGENTS);
  const facetLabel = (id: string, fallback: string) => {
    switch (id) {
      case "coordinator":
        return gt`Coordinator`;
      case "executor":
        return gt`Executor`;
      case "reviewer":
        return gt`Reviewer`;
      case "code-review":
        return gt`Code review`;
      case "data":
        return gt`Data`;
      case "database":
        return gt`Database`;
      case "product":
        return gt`Product`;
      case "delivery":
        return gt`Delivery`;
      case "engineering":
        return gt`Engineering`;
      case "quality":
        return gt`Quality`;
      case "security":
        return gt`Security`;
      case "documents":
        return gt`Documents`;
      default:
        return fallback;
    }
  };
  const dimensions = [
    { key: "typeIds", label: gt`Type`, options: options.types },
    { key: "specialtyIds", label: gt`Specialty`, options: options.specialties },
    { key: "agentIds", label: gt`Agent`, options: options.agents },
  ] as const;
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label={gt`Agent filters`}>
      {dimensions.map((dimension) => (
        <Popover key={dimension.key}>
          <PopoverTrigger render={<Button variant="outline" size="sm" />}>
            {dimension.label}
            {value[dimension.key].length ? ` · ${value[dimension.key].length}` : ""}
          </PopoverTrigger>
          <PopoverPopup align="start" width="sm" padding="compact">
            <fieldset className="flex max-h-64 flex-col gap-2 overflow-y-auto">
              <legend className="mb-2 text-sm font-medium">{dimension.label}</legend>
              {dimension.options.map((option) => (
                <label key={option.id} className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={value[dimension.key].includes(option.id)}
                    onCheckedChange={(checked) =>
                      onChange({
                        ...value,
                        [dimension.key]: checked
                          ? [...value[dimension.key], option.id]
                          : value[dimension.key].filter((id) => id !== option.id),
                      })
                    }
                  />
                  {dimension.key === "agentIds"
                    ? option.label[0]!.toUpperCase() + option.label.slice(1)
                    : facetLabel(option.id, option.label)}
                </label>
              ))}
            </fieldset>
          </PopoverPopup>
        </Popover>
      ))}
      {hasAgentFilters(value) ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onChange(EMPTY_AGENT_FILTERS)}
        >{gt`Clear filters`}</Button>
      ) : null}
    </div>
  );
}
