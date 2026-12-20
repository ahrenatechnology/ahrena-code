import { ChevronRightIcon } from "lucide-react";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import {
  ContextItemsLoadError,
  contextReportKey,
  formatContextShare,
  resolveContextView,
  type ContextActivity,
  type ContextColour,
  type ContextItem,
  type ContextItemsFailure,
  type ContextRow,
  type ContextSegment,
  type ContextSplit,
  type ContextView,
  type ContextWindowUsage,
} from "./ThreadDetailsContext.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const COLOUR_BACKGROUND: Readonly<Record<ContextColour, string>> = {
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
  "chart-5": "bg-chart-5",
  "chart-6": "bg-chart-6",
  "chart-muted-1": "bg-chart-muted-1",
  "chart-muted-2": "bg-chart-muted-2",
};

const CATEGORY_LABEL = {
  "System prompt": msg({ context: "context window category" })`System prompt`,
  "System tools": msg({ context: "context window category" })`System tools`,
  "MCP tools": msg({ context: "context window category" })`MCP tools`,
  "MCP instructions": msg({ context: "context window category" })`MCP instructions`,
  "Custom agents": msg({ context: "context window category" })`Custom agents`,
  "Memory files": msg({ context: "context window category" })`Memory files`,
  Skills: msg({ context: "context window category" })`Skills`,
  Messages: msg({ context: "context window category" })`Messages`,
  "Context files": msg({ context: "context window category" })`Context files`,
  Tools: msg({ context: "context window category" })`Tools`,
  Memory: msg({ context: "context window category" })`Memory`,
  "Kiro responses": msg({ context: "context window category" })`Kiro responses`,
  "Your prompts": msg({ context: "context window category" })`Your prompts`,
  "Session files": msg({ context: "context window category" })`Session files`,
} as const;

type ItemsState =
  | { readonly status: "loading"; readonly report: string }
  | {
      readonly status: "error";
      readonly report: string;
      readonly failure: ContextItemsFailure;
    }
  | {
      readonly status: "loaded";
      readonly report: string;
      readonly items: readonly ContextItem[];
    };

const isLoadError = Schema.is(ContextItemsLoadError);

/** A retry shows its loading state at least this long, so a read that fails again at once is seen. */
const RETRY_FEEDBACK_MS = 600;

export type LoadContextItems = (category: string) => Promise<readonly ContextItem[]>;

function useCategoryItems(
  usage: ContextWindowUsage | null,
  loadItems: LoadContextItems | undefined,
) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [states, setStates] = useState<Readonly<Record<string, ItemsState>>>({});
  const requests = useRef(new Map<string, number>());
  const report = contextReportKey(usage);

  const load = (category: string, feedbackMs = 0) => {
    if (usage === null || loadItems === undefined) return;
    const request = (requests.current.get(category) ?? 0) + 1;
    requests.current.set(category, request);
    const settle = (next: ItemsState) => {
      if (requests.current.get(category) !== request) return;
      setStates((previous) => ({ ...previous, [category]: next }));
    };
    setStates((previous) => {
      const known = previous[category];
      return known?.status === "loaded"
        ? previous
        : { ...previous, [category]: { status: "loading", report } };
    });
    const feedback =
      feedbackMs === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => setTimeout(resolve, feedbackMs));
    loadItems(category).then(
      async (items) => {
        await feedback;
        settle({ status: "loaded", report, items });
      },
      async (error: unknown) => {
        await feedback;
        const { stack: _stack, errorName: _errorName, ...safe } = safeErrorLogAttributes(error);
        console.warn("Failed to load context items", {
          operation: "load-context-items",
          category,
          ...safe,
        });
        settle({
          status: "error",
          report,
          failure: isLoadError(error) ? error.reason : "failed",
        });
      },
    );
  };

  const reloadOpen = useEffectEvent(() => {
    for (const category of open) load(category);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/set-state-in-effect, react/exhaustive-effect-dependencies -- refetches the open categories from the provider when a new report arrives; the settled responses are the only state it sets
  useEffect(() => reloadOpen(), [report]);

  const toggle = (category: string) => {
    const next = new Set(open);
    if (next.delete(category)) return setOpen(next);
    setOpen(next.add(category));
    const known = states[category];
    if (known === undefined || known.status === "error" || known.report !== report) load(category);
  };

  const retry = (category: string) => load(category, RETRY_FEEDBACK_MS);

  return { open, states, toggle, retry };
}

export interface ThreadDetailsContextProps {
  readonly usage: ContextWindowUsage | null;
  readonly supportsCompaction?: boolean;
  readonly activity?: ContextActivity;
  readonly turnsCompleted?: number;
  readonly compacting?: boolean;
  readonly onCompact?: () => void;
  readonly loadItems?: LoadContextItems;
}

export type ThreadDetailsContextControls = Omit<ThreadDetailsContextProps, "usage">;

/** The thread's context window: a summary row, and behind it the categories the provider reports. */
export function ThreadDetailsContext({
  usage,
  supportsCompaction = false,
  activity = "idle",
  turnsCompleted = 0,
  compacting = false,
  onCompact,
  loadItems,
}: ThreadDetailsContextProps): ReactElement {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const items = useCategoryItems(usage, loadItems);
  const view = resolveContextView(usage, turnsCompleted);
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={gt`Context window`}
      data-thread-details-compact-rows
    >
      <div className="text-xs">
        <SummaryRow
          view={view}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
          button={
            supportsCompaction ? (
              <CompactButton activity={activity} compacting={compacting} onCompact={onCompact} />
            ) : null
          }
        />
        {view.kind === "empty" ? (
          <p className="px-2.5 pt-1 text-2xs text-muted-foreground">
            {view.reason === "awaiting-first-turn"
              ? gt`Waiting for the first turn. Usage appears when the provider reports it.`
              : gt`This provider did not report context usage in this conversation.`}
          </p>
        ) : (
          <>
            {view.threshold !== null ? <ThresholdLabel threshold={view.threshold} /> : null}
            {expanded ? (
              <ExpandedBody view={view} items={items} loadable={loadItems !== undefined} />
            ) : null}
          </>
        )}
      </div>
    </ThreadDetailsSection>
  );
}

type ReportedView = Extract<ContextView, { kind: "reported" }>;

function ThresholdLabel({
  threshold,
}: {
  readonly threshold: NonNullable<ReportedView["threshold"]>;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const tokens = formatContextWindowTokens(threshold.tokens, locale);
  const percent = threshold.percent;
  return (
    <p className="flex items-center gap-1.5 px-2.5 text-2xs text-muted-foreground">
      <span aria-hidden className="h-2 w-px bg-foreground/75" />
      {gt`compacts at ${{ tokens }} (${{ percent }}%)`}
    </p>
  );
}

function SummaryRow({
  view,
  expanded,
  onToggle,
  button,
}: {
  readonly view: ContextView;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly button: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const content =
    view.kind === "empty" ? (
      <>
        <ChevronRightIcon
          aria-hidden
          data-context-chevron
          className="size-3 shrink-0 text-muted-foreground"
        />
        <Bar label={gt`Context usage unavailable`} segments={[]} threshold={null} />
        <span data-context-value data-context-tone="none" className="text-muted-foreground">
          {"–"}
        </span>
      </>
    ) : (
      <>
        <Bar
          label={barLabel(view, gt, locale)}
          segments={view.segments}
          threshold={view.threshold?.percent ?? null}
        />
        <span
          data-context-value
          data-context-tone={view.tone ?? "none"}
          className={cn(
            "shrink-0 text-end font-medium tabular-nums",
            view.tone === "error"
              ? "text-error-foreground"
              : view.tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground/80",
          )}
        >
          {summaryValue(view, locale)}
        </span>
      </>
    );
  return (
    <div className="flex h-6 items-center gap-2">
      {view.kind === "empty" ? (
        <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2.5">{content}</div>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-expanded={expanded}
                onClick={onToggle}
                className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
              />
            }
          >
            <ChevronRightIcon
              aria-hidden
              data-context-chevron
              className={cn("size-3 shrink-0 text-muted-foreground", expanded && "rotate-90")}
            />
            {content}
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={16}>
            <div className="flex flex-col gap-0.5">
              <span className="text-foreground">{gt`Context window`}</span>
              <span className="text-muted-foreground">{exactTokens(view, gt, locale)}</span>
              {view.threshold !== null ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(view.threshold.tokens, m, locale)}
                </span>
              ) : null}
            </div>
          </TooltipPopup>
        </Tooltip>
      )}
      {button ? <div className="shrink-0 pr-2.5">{button}</div> : null}
    </div>
  );
}

type Translate = ReturnType<typeof useGT>;

function summaryValue(view: ReportedView, locale: string | undefined): string {
  const used = formatContextWindowTokens(view.usedTokens, locale);
  if (view.maxTokens !== null)
    return `${used} / ${formatContextWindowTokens(view.maxTokens, locale)}`;
  return view.usedPercent !== null ? formatContextShare(view.usedPercent, locale) : used;
}

function barLabel(view: ReportedView, gt: Translate, locale: string | undefined): string {
  const used = formatContextWindowTokens(view.usedTokens, locale);
  if (view.maxTokens !== null) {
    const max = formatContextWindowTokens(view.maxTokens, locale);
    return gt`${{ used }} of ${{ max }} tokens used`;
  }
  if (view.usedPercent !== null) {
    const percent = formatContextShare(view.usedPercent, locale);
    return gt`${{ percent }} of the context window used`;
  }
  return gt`${{ used }} tokens used`;
}

function exactTokens(view: ReportedView, gt: Translate, locale: string | undefined): string {
  const used = view.usedTokens.toLocaleString(locale);
  if (view.maxTokens === null) return gt`${{ used }} tokens used`;
  return gt`${{ used }} of ${{ max: view.maxTokens.toLocaleString(locale) }} tokens`;
}

function Bar({
  label,
  segments,
  threshold,
}: {
  readonly label: string;
  readonly segments: readonly ContextSegment[];
  readonly threshold: number | null;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      className="relative flex h-1.5 min-w-8 flex-1 rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20"
    >
      <span className="flex size-full overflow-hidden rounded-full">
        {segments.map((segment) => (
          <span
            key={segment.id}
            data-context-segment={segment.id}
            data-tokens={segment.tokens}
            className={cn("h-full min-w-0.5 shrink-0", COLOUR_BACKGROUND[segment.colour])}
            style={{ width: `${segment.widthPercent}%` }}
          />
        ))}
      </span>
      {threshold !== null ? (
        <span
          aria-hidden
          className="absolute -top-0.5 h-2.5 w-px -translate-x-1/2 bg-foreground/75"
          style={{ left: `${threshold}%` }}
        />
      ) : null}
    </span>
  );
}

function CompactButton({
  activity,
  compacting,
  onCompact,
}: {
  readonly activity: ContextActivity;
  readonly compacting: boolean;
  readonly onCompact: (() => void) | undefined;
}) {
  const gt = useGT();
  if (compacting) {
    return (
      <Button size="micro" variant="outline" disabled>
        <Spinner aria-hidden />
        {gt`Compacting…`}
      </Button>
    );
  }
  if (activity === "idle") {
    return (
      <Button size="micro" variant="outline" onClick={onCompact}>
        {gt`Compact`}
      </Button>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="micro" variant="outline" aria-disabled="true" />}>
        {gt`Compact`}
      </TooltipTrigger>
      <TooltipPopup role="tooltip" side="left" sideOffset={16}>
        {activity === "running"
          ? gt`Wait for the current turn to finish before compacting.`
          : activity === "awaiting-approval"
            ? gt`Answer the pending approval before compacting.`
            : activity === "awaiting-input"
              ? gt`Answer the pending question before compacting.`
              : gt`Compact is not available right now.`}
      </TooltipPopup>
    </Tooltip>
  );
}

function ExpandedBody({
  view,
  items,
  loadable,
}: {
  readonly view: ReportedView;
  readonly items: ReturnType<typeof useCategoryItems>;
  readonly loadable: boolean;
}) {
  const gt = useGT();
  const hasRows = view.rows.length > 0;
  return (
    <div className="mt-1 flex flex-col">
      {view.split !== null ? <SplitRows split={view.split} /> : null}
      {view.rows.map((row) => (
        <CategoryRow key={row.id} row={row} view={view} items={items} loadable={loadable} />
      ))}
      {view.free !== null ? (
        <>
          <Divider />
          <PlainRow
            id="free"
            free
            dot={
              <span
                data-context-dot
                className="size-2 shrink-0 rounded-full border border-muted-foreground/60"
              />
            }
            label={gt`Free`}
            tokens={view.free.tokens}
            percent={view.free.percent}
            maxTokens={view.maxTokens}
          />
        </>
      ) : null}
      {view.deferred.length > 0 ? <DeferredRows deferred={view.deferred} /> : null}
      {!hasRows ? (
        <>
          {view.split !== null ? <Divider /> : null}
          <p className="px-2.5 py-1 text-2xs text-muted-foreground">
            {gt`This provider does not break the context down into categories.`}
          </p>
        </>
      ) : null}
    </div>
  );
}

function Divider() {
  return <div role="separator" className="my-1 border-t border-dashed border-border/65" />;
}

function categoryLabel(id: string, m: ReturnType<typeof useMessages>): string {
  const label = (
    CATEGORY_LABEL as Readonly<Record<string, (typeof CATEGORY_LABEL)[keyof typeof CATEGORY_LABEL]>>
  )[id];
  return label === undefined ? id : m(label);
}

function Tip({
  render,
  label,
  tokens,
  maxTokens,
  plain = false,
  children,
}: {
  readonly render: ReactElement;
  readonly label: string;
  readonly tokens: number;
  readonly maxTokens: number | null;
  readonly plain?: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const used = tokens.toLocaleString(locale);
  return (
    <Tooltip>
      <TooltipTrigger render={render}>{children}</TooltipTrigger>
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">
          <span className="text-foreground">{label}</span>
          <span className="text-muted-foreground">
            {plain
              ? gt`${{ used }} tokens`
              : maxTokens !== null
                ? gt`${{ used }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`
                : gt`${{ used }} tokens used`}
          </span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

const ROW_CLASS = "flex min-h-6 items-center gap-2 rounded-lg px-2.5 text-start";

function PlainRow({
  id,
  dot,
  label,
  tokens,
  percent,
  maxTokens,
  indent = false,
  free = false,
}: {
  readonly id: string;
  readonly dot: ReactNode;
  readonly label: string;
  readonly tokens: number;
  readonly percent: number | null;
  readonly maxTokens: number | null;
  readonly indent?: boolean;
  readonly free?: boolean;
}) {
  const locale = useFormattingLocale();
  return (
    <Tip
      render={
        <div
          {...(free ? { "data-context-free": "" } : { "data-context-row": id })}
          className={cn(ROW_CLASS, indent && "pl-7")}
        />
      }
      label={label}
      tokens={tokens}
      maxTokens={maxTokens}
    >
      <span className="w-3 shrink-0" aria-hidden />
      {dot}
      <span className="min-w-0 flex-1 break-words">{label}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {formatContextWindowTokens(tokens, locale)}
      </span>
      <span className="w-12 shrink-0 text-end tabular-nums text-muted-foreground">
        {percent === null ? "" : formatContextShare(percent, locale)}
      </span>
    </Tip>
  );
}

function Dot({ colour }: { readonly colour: ContextColour }) {
  return (
    <span
      data-context-dot
      className={cn("size-2 shrink-0 rounded-full", COLOUR_BACKGROUND[colour])}
    />
  );
}

function CategoryRow({
  row,
  view,
  items,
  loadable,
}: {
  readonly row: ContextRow;
  readonly view: ReportedView;
  readonly items: ReturnType<typeof useCategoryItems>;
  readonly loadable: boolean;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const label = categoryLabel(row.id, m);
  if (!row.hasItems || !loadable) {
    return (
      <PlainRow
        id={row.id}
        dot={<Dot colour={row.colour} />}
        label={label}
        tokens={row.tokens}
        percent={row.percent}
        maxTokens={view.maxTokens}
      />
    );
  }
  const open = items.open.has(row.id);
  return (
    <>
      <Tip
        render={
          <button
            type="button"
            data-context-row={row.id}
            aria-expanded={open}
            onClick={() => items.toggle(row.id)}
            className={cn(
              ROW_CLASS,
              "cursor-pointer outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]",
            )}
          />
        }
        label={label}
        tokens={row.tokens}
        maxTokens={view.maxTokens}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 text-muted-foreground", open && "rotate-90")}
        />
        <Dot colour={row.colour} />
        <span className="min-w-0 flex-1 break-words">{label}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatContextWindowTokens(row.tokens, locale)}
        </span>
        <span className="w-12 shrink-0 text-end tabular-nums text-muted-foreground">
          {row.percent === null ? "" : formatContextShare(row.percent, locale)}
        </span>
      </Tip>
      {open ? <ItemsArea id={row.id} items={items} /> : null}
    </>
  );
}

function ItemsArea({
  id,
  items,
}: {
  readonly id: string;
  readonly items: ReturnType<typeof useCategoryItems>;
}) {
  const gt = useGT();
  const state = items.states[id];
  if (state === undefined || state.status === "loading") {
    return (
      <div
        role="status"
        aria-label={gt`Loading items`}
        className="flex flex-col gap-1.5 py-1 pl-7 pr-2.5"
      >
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-3 w-3/4" />
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="flex flex-col items-start gap-1 py-1 pl-7 pr-2.5">
        <p className="text-muted-foreground">
          {state.failure === "session_closed"
            ? gt`The session is closed. Send a message to refresh the items.`
            : gt`Could not load the items.`}
        </p>
        {state.failure === "failed" ? (
          <Button size="micro" variant="outline" onClick={() => items.retry(id)}>
            {gt`Try again`}
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="max-h-40 overflow-y-auto">
      <ItemRows items={state.items} depth={0} />
    </div>
  );
}

function ItemRows({
  items,
  depth,
}: {
  readonly items: readonly ContextItem[];
  readonly depth: 0 | 1;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  return items.map((item) => (
    <div key={item.label}>
      <div className={cn("flex min-h-6 items-center gap-2 pr-2.5", depth === 0 ? "pl-7" : "pl-10")}>
        <Tip
          render={<span className="min-w-0 flex-1 truncate" />}
          label={item.label}
          tokens={item.tokens}
          maxTokens={null}
          plain
        >
          {item.label}
        </Tip>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatContextWindowTokens(item.tokens, locale)}
        </span>
      </div>
      {item.children ? <ItemRows items={item.children} depth={1} /> : null}
      {item.omittedCount ? (
        <div className="flex min-h-6 items-center gap-2 pl-10 pr-2.5 text-muted-foreground">
          <span className="min-w-0 flex-1">
            {gt`${plural(
              { count: item.omittedCount },
              {
                one: part`+${{ count: item.omittedCount }} tool`,
                other: part`+${{ count: item.omittedCount }} tools`,
              },
            )}`}
          </span>
          {item.omittedTokens === undefined ? null : (
            <span className="shrink-0 tabular-nums">
              {formatContextWindowTokens(item.omittedTokens, locale)}
            </span>
          )}
        </div>
      ) : null}
    </div>
  ));
}

function SplitRows({ split }: { readonly split: ContextSplit }) {
  const gt = useGT();
  const maxTokens = null;
  return (
    <>
      <PlainRow
        id="input"
        dot={
          <span
            data-context-dot
            className="relative size-2 shrink-0 overflow-hidden rounded-full bg-chart-2"
          >
            <span className="absolute inset-y-0 left-0 w-1/2 bg-chart-1" />
          </span>
        }
        label={gt`Input`}
        tokens={split.input}
        percent={null}
        maxTokens={maxTokens}
      />
      {split.cached !== null ? (
        <PlainRow
          id="cached"
          dot={<Dot colour="chart-2" />}
          label={gt`of which cached`}
          tokens={split.cached}
          percent={null}
          maxTokens={maxTokens}
          indent
        />
      ) : null}
      <PlainRow
        id="output"
        dot={<Dot colour="chart-3" />}
        label={gt`Output`}
        tokens={split.output}
        percent={null}
        maxTokens={maxTokens}
      />
      {split.reasoning !== null ? (
        <PlainRow
          id="reasoning"
          dot={<span className="size-2 shrink-0" aria-hidden />}
          label={gt`of which reasoning`}
          tokens={split.reasoning}
          percent={null}
          maxTokens={maxTokens}
          indent
        />
      ) : null}
    </>
  );
}

function DeferredRows({ deferred }: { readonly deferred: ReportedView["deferred"] }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  return (
    <>
      <Divider />
      <p className="px-2.5 py-1 text-2xs text-muted-foreground">
        {gt`Deferred (not counted as used)`}
      </p>
      {deferred.map((entry) => {
        const label = categoryLabel(entry.id, m);
        return (
          <Tip
            key={entry.id}
            render={
              <div
                data-context-deferred={entry.id}
                className="flex min-h-6 items-center gap-2 pl-7 pr-2.5"
              />
            }
            label={label}
            tokens={entry.tokens}
            maxTokens={null}
            plain
          >
            <span className="min-w-0 flex-1 break-words">{label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {formatContextWindowTokens(entry.tokens, locale)}
            </span>
          </Tip>
        );
      })}
    </>
  );
}
