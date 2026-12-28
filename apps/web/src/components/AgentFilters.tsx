import {
  agentFilterOptions,
  EMPTY_AGENT_FILTERS,
  FRAMEWORK_AGENTS,
  type AgentFacet,
  type AgentFilters as Filters,
} from "@t3tools/contracts";
import { ListFilterIcon } from "lucide-react";
import { useGT } from "gt-react";
import { Button } from "./ui/button";
import { Popover, PopoverTrigger, PopoverPopup } from "./ui/popover";
import { Checkbox } from "./ui/checkbox";

/** The on-screen name of an agent type or specialty; product and language names stay as given. */
export function agentFacetLabel(
  gt: ReturnType<typeof useGT>,
  id: string,
  fallback: string,
): string {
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
    case "llm-systems":
      return gt`LLM systems`;
    default:
      return fallback;
  }
}

export function AgentFilters({
  value,
  onChange,
  sidebar = false,
}: {
  sidebar?: boolean;
  value: Filters;
  onChange: (filters: Filters) => void;
}) {
  const gt = useGT();
  const options = agentFilterOptions(FRAMEWORK_AGENTS);
  const dimensions = [
    { key: "typeIds", label: gt`Type`, options: options.types },
    { key: "specialtyIds", label: gt`Specialty`, options: options.specialties },
    { key: "agentIds", label: gt`Agent`, options: options.agents },
  ] as const;
  const activeCount = dimensions.filter(({ key }) => value[key].length > 0).length;
  const controls = (
    <div
      className={sidebar ? "grid grid-cols-1 gap-2" : "flex flex-wrap items-center gap-1.5"}
      role="group"
      aria-label={gt`Agent filters`}
    >
      {dimensions.map((dimension) => {
        const optionLabel = (option: AgentFacet) =>
          dimension.key === "agentIds"
            ? option.label[0]!.toUpperCase() + option.label.slice(1)
            : agentFacetLabel(gt, option.id, option.label);
        const current = value[dimension.key];
        return (
          <Popover key={dimension.key}>
            <PopoverTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  className={sidebar ? "justify-between" : undefined}
                />
              }
            >
              {dimension.label}
              {sidebar ? (
                <span className="truncate text-muted-foreground">
                  {dimension.options
                    .filter((option) => current.includes(option.id))
                    .map(optionLabel)
                    .join(", ") || gt`Any`}
                </span>
              ) : current.length ? (
                ` · ${current.length}`
              ) : (
                ""
              )}
            </PopoverTrigger>
            <PopoverPopup align="start" width="sm" padding="compact" aria-label={dimension.label}>
              <fieldset className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                <legend className="mb-2 text-sm font-medium">{dimension.label}</legend>
                {dimension.options.map((option) => (
                  <label key={option.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={current.includes(option.id)}
                      onCheckedChange={(checked) =>
                        onChange({
                          ...value,
                          [dimension.key]: checked
                            ? [...current, option.id]
                            : current.filter((id) => id !== option.id),
                        })
                      }
                    />
                    {optionLabel(option)}
                  </label>
                ))}
              </fieldset>
            </PopoverPopup>
          </Popover>
        );
      })}
      {sidebar || activeCount > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={activeCount === 0}
          onClick={() => onChange(EMPTY_AGENT_FILTERS)}
        >{gt`Clear filters`}</Button>
      ) : null}
    </div>
  );
  if (!sidebar) return controls;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost-muted" size="compact" />}>
        <ListFilterIcon aria-hidden className="hidden @max-[14rem]/thread-header:block" />
        <span className="@max-[14rem]/thread-header:sr-only">{gt`Filters`}</span>
        {activeCount > 0 && <span className="tabular-nums">{activeCount}</span>}
      </PopoverTrigger>
      <PopoverPopup align="end" padding="compact" width="sm" aria-label={gt`Agent filters`}>
        {controls}
      </PopoverPopup>
    </Popover>
  );
}
