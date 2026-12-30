import type { KnowledgeAction, OwnedMemoryResult, OwnedMemoryRequest } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { useStableCallback } from "../hooks/useStableCallback";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

type Selection = KnowledgeAction["selection"];
type Source = Selection["source"];
type Category = Selection["categories"][number];
type Command = KnowledgeAction["command"];
type Preview = Extract<OwnedMemoryResult, { status: "knowledgePreview" }>;
type Progress = Extract<OwnedMemoryResult, { status: "knowledgeProgress" }>;
type Item = Progress["pending"][number];
type Props = {
  project: { title: string; label: string };
  run: (
    action: KnowledgeAction | Extract<OwnedMemoryRequest["action"], { kind: "knowledgeSources" }>,
  ) => Promise<OwnedMemoryResult | null>;
  denied: () => void;
  close: () => void;
  scope: string;
};

type Recent = Extract<OwnedMemoryResult, { status: "knowledgeSources" }>["sources"];

export function useKnowledgeLabels() {
  const gt = useGT();
  const sources: Record<Source, string> = {
    claude: "Claude",
    codex: "Codex",
    ahrena: gt`Ahrena conversations`,
    git: "Git",
    adr: "ADRs",
    "github-issue": gt`GitHub issues`,
    "github-pr": gt`GitHub pull requests`,
    "github-discussion": gt`GitHub discussions`,
    linear: "Linear",
  };
  const categories: Record<Category, string> = {
    decision: gt`Decisions`,
    architecture: gt`Architecture`,
    correction: gt`Corrections`,
    preference: gt`Preferences`,
    lesson: gt`Lessons`,
  };
  return { sources, categories };
}

function Choice({
  label,
  checked,
  change,
}: {
  label: string;
  checked: boolean;
  change: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 py-1">
      <Checkbox aria-label={label} checked={checked} onCheckedChange={change} />
      {label}
    </label>
  );
}

function Setup({
  select,
  recent,
  restore,
}: {
  select: (selection: Selection) => void;
  recent: Recent;
  restore: (entry: Recent[number]) => void;
}) {
  const gt = useGT();
  const { sources, categories } = useKnowledgeLabels();
  const [source, setSource] = useState<Source | null>(null);
  const [days, setDays] = useState<number | null>(null);
  const [provider, setProvider] = useState<"local" | null>(null);
  const [chosen, choose] = useState<Category[]>([]);
  const ranges = [
    { value: 7, label: gt`Last 7 days` },
    { value: 30, label: gt`Last 30 days` },
    { value: 90, label: gt`Last 90 days` },
  ];
  function preview() {
    if (!source || !days || !provider || !chosen.length) return;
    const to = Date.now();
    select({
      source,
      from: to - days * 86400000,
      to,
      provider,
      categories: chosen,
      destination: "project",
    });
  }
  return (
    <>
      <p className="text-muted-foreground">{gt`Choose one source per analysis. Only accepted suggestions enter project memory.`}</p>
      {recent.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span>{gt`Recent analyses`}</span>
          {recent.map((s) => (
            <Button key={s.selection.source} variant="outline" onClick={() => restore(s)}>
              {sources[s.selection.source]}
            </Button>
          ))}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <span>{gt`Date range`}</span>
          <Select items={ranges} value={days} onValueChange={setDays}>
            <SelectTrigger aria-label={gt`Date range`}>
              <SelectValue placeholder={gt`Select`} />
            </SelectTrigger>
            <SelectPopup>
              {ranges.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="space-y-2">
          <span>{gt`Provider`}</span>
          <Select<"local">
            items={[{ value: "local", label: gt`Local` }]}
            value={provider}
            onValueChange={setProvider}
          >
            <SelectTrigger aria-label={gt`Provider`}>
              <SelectValue placeholder={gt`Select`} />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="local">{gt`Local`}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset>
          <legend className="mb-2 font-medium">{gt`Source`}</legend>
          {(Object.keys(sources) as Source[]).map((s) => (
            <Choice
              key={s}
              label={sources[s]}
              checked={source === s}
              change={(on) => setSource(on ? s : null)}
            />
          ))}
        </fieldset>
        <fieldset>
          <legend className="mb-2 font-medium">{gt`Categories`}</legend>
          {(Object.keys(categories) as Category[]).map((c) => (
            <Choice
              key={c}
              label={categories[c]}
              checked={chosen.includes(c)}
              change={(on) => choose(on ? [...chosen, c] : chosen.filter((x) => x !== c))}
            />
          ))}
        </fieldset>
      </div>
      <Button
        disabled={!days || !provider || !source || !chosen.length}
        onClick={preview}
      >{gt`Preview scope`}</Button>
    </>
  );
}

function Consent({ preview, start }: { preview: Preview; start: (command: Command) => void }) {
  const gt = useGT();
  const [authorized, authorize] = useState(false);
  const [activated, activate] = useState(false);
  const { account, directory, digest } = preview;
  const ready = authorized && (!account || activated);
  return (
    <>
      {account && directory && (
        <div className="space-y-2 rounded-lg border p-4 wrap-anywhere">
          <p>
            {gt`Account`} · <bdi>{account}</bdi>
          </p>
          <p>
            {gt`Directory`} · <bdi>{directory}</bdi>
          </p>
          <Choice
            label={gt`Confirm this account and directory and activate the source`}
            checked={activated}
            change={activate}
          />
        </div>
      )}
      <Choice
        label={gt`I authorize local analysis of this scope for this project.`}
        checked={authorized}
        change={authorize}
      />
      <Button
        disabled={!ready}
        onClick={() => {
          if (ready)
            start({
              kind: "start",
              digest,
              confirmed: true,
              ...(account && directory ? { account, directory, activate: true } : {}),
            });
        }}
      >{gt`Start analysis`}</Button>
    </>
  );
}

function Suggestion({ item, decide }: { item: Item; decide: (command: Command) => void }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { categories } = useKnowledgeLabels();
  const [edit, setEdit] = useState<string | null>(null);
  const conflict = item.relation === "conflict";
  const superseded = item.relation === "superseded";
  return (
    <article className="space-y-3 rounded-lg border p-4 wrap-anywhere">
      <h3 className="font-medium">
        {categories[item.category]} {conflict ? gt`Conflict` : superseded ? gt`Superseded` : null}
      </h3>
      <p className="text-xs text-muted-foreground">
        {new Date(item.occurredAt).toLocaleString(locale)} · {gt`Reference`}{" "}
        <code>{item.reference}</code>
      </p>
      <p dir="auto">{item.summary}</p>
      {edit !== null && (
        <Input
          aria-label={gt`Edit suggestion`}
          maxLength={512}
          value={edit}
          onChange={(e) => setEdit(e.target.value)}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {!superseded && (
          <>
            <Button variant="outline" onClick={() => setEdit(edit === null ? item.summary : null)}>
              {edit === null ? gt`Edit` : gt`Discard changes`}
            </Button>
            <Button
              disabled={edit !== null && !edit.trim()}
              onClick={() =>
                decide({
                  kind: "review",
                  id: item.id,
                  decision: "accept",
                  ...(edit === null ? {} : { edit: edit.trim() }),
                })
              }
            >
              {conflict ? gt`Accept as new version` : gt`Accept`}
            </Button>
          </>
        )}
        <Button
          variant="outline"
          onClick={() => decide({ kind: "review", id: item.id, decision: "reject" })}
        >{gt`Reject`}</Button>
      </div>
    </article>
  );
}

function Analysis({
  progress,
  send,
  listed,
}: {
  progress: Progress;
  listed: boolean;
  send: (command: Command) => void;
}) {
  const gt = useGT();
  const [review, open] = useState(false);
  const [revokeGrantId, setRevokeGrantId] = useState<string | null>(null);
  const { phase, batch, cursor, pending, grantId } = progress;
  const labels = {
    running: gt`Running`,
    paused: gt`Paused`,
    failed: gt`Failed`,
    cancelled: gt`Cancelled`,
    complete: gt`Complete`,
    revoked: gt`Access revoked`,
  };
  if (phase === "revoked") return <p role="status">{labels.revoked}</p>;
  if (revokeGrantId === grantId)
    return (
      <>
        <p>{gt`Revoke access to this source and stop using its accepted suggestions?`}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setRevokeGrantId(null)}>{gt`Back`}</Button>
          <Button
            variant="destructive"
            onClick={() => send({ kind: "revoke", grantId: revokeGrantId })}
          >{gt`Confirm revocation`}</Button>
        </div>
      </>
    );
  if (review && !listed && phase === "complete")
    return (
      <>
        <Button variant="outline" onClick={() => open(false)}>{gt`Back`}</Button>
        <h2 className="font-medium">
          {gt`Review`} ({pending.length})
        </h2>
        {pending.length === 0 && <p role="status">{gt`No suggestions to review.`}</p>}
        {pending.map((item) => (
          <Suggestion key={item.id} item={item} decide={send} />
        ))}
        {progress.nextAfterId !== undefined && (
          <Button
            variant="outline"
            onClick={() => {
              if (progress.nextAfterId !== undefined)
                send({ kind: "status", afterId: progress.nextAfterId });
            }}
          >{gt`Load more`}</Button>
        )}
      </>
    );
  return (
    <>
      <p role="status">
        {labels[phase]} · {gt`Batch`} {batch} · {gt`Position`} {cursor}
      </p>
      <div className="flex flex-wrap gap-2">
        {phase === "running" && (
          <Button
            variant="outline"
            onClick={() => send({ kind: "cancel" })}
          >{gt`Cancel analysis`}</Button>
        )}
        {(phase === "failed" || phase === "cancelled") && (
          <Button onClick={() => send({ kind: "resume" })}>{gt`Resume`}</Button>
        )}
        {phase === "complete" && (
          <Button
            onClick={() => {
              open(true);
              if (listed) send({ kind: "status" });
            }}
          >
            {gt`Open review`}
            {!listed && ` (${pending.length})`}
          </Button>
        )}
        <Button
          variant="outline"
          onClick={() => setRevokeGrantId(grantId)}
        >{gt`Revoke access`}</Button>
      </div>
    </>
  );
}

type State = { selection: Selection; listed?: boolean; result: Preview | Progress };
function validBinding(source: Source, preview: Preview) {
  const external =
    source === "claude" ||
    source === "codex" ||
    source === "github-issue" ||
    source === "github-pr" ||
    source === "github-discussion" ||
    source === "linear";
  return external
    ? Boolean(preview.account && preview.directory)
    : preview.account === null && preview.directory === null;
}

export function KnowledgeImport(props: Props): React.JSX.Element {
  return <ImportSession key={props.scope} {...props} />;
}

function ImportSession({ project, run, denied, close }: Props): React.JSX.Element {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { sources, categories } = useKnowledgeLabels();
  const [recent, setRecent] = useState<Recent>([]);
  const [state, setState] = useState<State | null>(null);
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const lock = useRef(false);
  const sequence = useRef(0);
  const result = state?.result;
  const running = result?.status === "knowledgeProgress" && result.phase === "running";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard replies after the project or session unmounts
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const list = useStableCallback(async () => {
    const id = ++sequence.current;
    setRecent([]);
    const response = await run({ kind: "knowledgeSources" });
    if (!active.current || id !== sequence.current) return;
    if (response?.status === "denied") denied();
    else if (response?.status === "knowledgeSources") setRecent(response.sources);
    else fail(gt`Could not verify the analysis. Check its status before trying again.`);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh server-owned analyses when returning to setup
  useEffect(() => {
    if (!state) void list();
  }, [state, list]);
  const send = useStableCallback(async (selection: Selection, command: Command) => {
    if (!active.current || lock.current) return;
    const id = ++sequence.current;
    if (command.kind !== "status" || !running) {
      lock.current = true;
      setBusy(true);
    }
    fail("");
    const response = await run({ kind: "knowledge", selection, command });
    if (!active.current || id !== sequence.current) return;
    lock.current = false;
    setBusy(false);
    if (response?.status === "denied") {
      denied();
      return;
    }
    if (
      command.kind === "preview" &&
      response?.status === "knowledgePreview" &&
      validBinding(selection.source, response)
    ) {
      setState({ selection, result: response });
      return;
    }
    if (
      command.kind !== "preview" &&
      response?.status === "knowledgeProgress" &&
      (result?.status !== "knowledgeProgress" ||
        (result.generation === response.generation && result.grantId === response.grantId))
    ) {
      const append =
        command.kind === "status" &&
        command.afterId !== undefined &&
        result?.status === "knowledgeProgress" &&
        response.phase === "complete";
      setState({
        selection,
        result: append
          ? { ...response, pending: [...result.pending, ...response.pending] }
          : response,
      });
      return;
    }
    setState(null);
    fail(
      response?.status === "notConnected"
        ? gt`This source is not connected for this project. Connect it in Settings.`
        : response?.status === "unsupported"
          ? gt`This source is unavailable for this project.`
          : gt`Could not verify the analysis. Check its status before trying again.`,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh only the current server job while it is running
  useEffect(() => {
    if (!running || !state || busy) return;
    const timer = window.setTimeout(() => void send(state.selection, { kind: "status" }), 2000);
    return () => window.clearTimeout(timer);
  }, [state, running, busy, send]);
  return (
    <section className="space-y-4" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{gt`Import knowledge`}</h2>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            sequence.current++;
            if (state) {
              setState(null);
              fail("");
            } else close();
          }}
        >
          {state ? gt`Change scope` : gt`Back`}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div inert={busy} className="space-y-4 rounded-lg border p-4">
        {state ? (
          <>
            <div className="space-y-1 wrap-anywhere">
              <h3 className="font-medium">
                {project.title} · {project.label}
              </h3>
              <p>
                {sources[state.selection.source]} · {gt`Local`} ·{" "}
                {state.selection.categories.map((c) => categories[c]).join(" · ")}
              </p>
              <p className="text-muted-foreground">
                {new Date(state.selection.from).toLocaleString(locale)} –{" "}
                {new Date(state.selection.to).toLocaleString(locale)}
              </p>
            </div>
            {result?.status === "knowledgePreview" && (
              <Consent preview={result} start={(command) => void send(state.selection, command)} />
            )}
            {result?.status === "knowledgeProgress" && (
              <Analysis
                key={state.selection.source}
                listed={state.listed === true}
                progress={result}
                send={(command) => void send(state.selection, command)}
              />
            )}
          </>
        ) : (
          <Setup
            recent={recent}
            select={(s) => void send(s, { kind: "preview" })}
            restore={({ selection, ...progress }) => {
              fail("");
              setState({
                selection,
                listed: true,
                result: { status: "knowledgeProgress", ...progress, pending: [] },
              });
            }}
          />
        )}
      </div>
      {busy && <p role="status">{gt`Loading…`}</p>}
    </section>
  );
}
