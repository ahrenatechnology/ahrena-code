import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OwnedMemoryPreferences, WS_METHODS } from "@t3tools/contracts";
import type { EnvironmentRpcSuccess } from "@t3tools/client-runtime/rpc";
import { Equal } from "effect";
import { useGT } from "gt-react";
import { useState, useEffect } from "react";
import {
  readMemoryPreferences,
  useMemoryEmbeddingModel,
  writeMemoryPreferences,
} from "../../state/memory";
import { useEnvironmentSessionId } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useStableCallback } from "../../hooks/useStableCallback";
import { MemoryEmbeddingModelRow } from "./MemoryEmbeddingModel";
import { SettingsSection, SettingsRow } from "./settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../ui/select";

const silent = { reportFailure: false, reportDefect: false };
type Available = Extract<
  EnvironmentRpcSuccess<typeof WS_METHODS.serverGetOwnedMemoryPreferences>,
  { status: "available" }
>;

export function MemoryStorage({
  environmentId,
}: {
  environmentId: EnvironmentId;
}): React.JSX.Element | null {
  const gt = useGT();
  const session = useEnvironmentSessionId(environmentId);
  const canRead = useAtomValue(readMemoryPreferences.permissionAtom(environmentId));
  const canWrite = useAtomValue(writeMemoryPreferences.permissionAtom(environmentId));
  if (!canRead) return null;
  return (
    <SettingsSection
      title={gt`Optimization and storage`}
      description={gt`Changes apply to all clients connected to this environment.`}
    >
      <StorageLoader
        key={JSON.stringify([environmentId, session, canWrite])}
        environmentId={environmentId}
        canWrite={canWrite}
      />
    </SettingsSection>
  );
}
function StorageLoader({
  environmentId,
  canWrite,
}: {
  environmentId: EnvironmentId;
  canWrite: boolean;
}) {
  const gt = useGT();
  const read = useStableCallback(useAtomCommand(readMemoryPreferences, silent));
  const [attempt, retry] = useState(0);
  const [state, set] = useState<{ attempt: number; value: Available | null }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize preferences with the selected environment and cancel obsolete reads
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    let active = true;
    void read({ environmentId, input: {} }, { signal: controller.signal }).then((result) => {
      window.clearTimeout(timer);
      if (active)
        set({
          attempt,
          value:
            result._tag === "Success" && result.value.status === "available" ? result.value : null,
        });
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [read, environmentId, attempt]);
  if (state?.attempt !== attempt) return <p role="status">{gt`Loading…`}</p>;
  const refresh = () => retry((n) => n + 1);
  if (!state.value)
    return (
      <SettingsRow
        title={gt`Could not check memory in this environment.`}
        control={<Button onClick={refresh}>{gt`Retry`}</Button>}
      />
    );
  return (
    <StorageForm
      environmentId={environmentId}
      data={state.value}
      canWrite={canWrite}
      refresh={refresh}
    />
  );
}
function StorageForm({
  environmentId,
  data,
  canWrite,
  refresh,
}: {
  environmentId: EnvironmentId;
  data: Available;
  canWrite: boolean;
  refresh: () => void;
}) {
  const gt = useGT();
  const write = useAtomCommand(writeMemoryPreferences, silent);
  const model = useMemoryEmbeddingModel(environmentId);
  const installed = model.status ? model.status.state === "installed" : data.localModelInstalled;
  const [saved, save] = useState({ ...data.preferences, observationRetentionDays: null });
  const [draft, edit] = useState<OwnedMemoryPreferences>(saved);
  const [status, show] = useState<"idle" | "saving" | "applied" | "failed">("idle");
  const busy = status === "saving";
  const disabled = busy || !canWrite || status === "failed";
  const dirty = !Equal.equals(saved, draft);
  function change(patch: Partial<OwnedMemoryPreferences>) {
    show("idle");
    edit({ ...draft, ...patch });
  }
  async function apply() {
    if (disabled || !dirty) return;
    show("saving");
    const preferences = { ...draft, observationRetentionDays: null };
    const result = await write(
      { environmentId, input: { preferences } },
      { signal: AbortSignal.timeout(100000) },
    );
    if (result._tag === "Success" && result.value.status === "applied") {
      save(preferences);
      show("applied");
    } else show("failed");
  }
  const embeddings = gt`Local embeddings`;
  const dedup = gt`Semantic deduplication`;
  const compress = gt`Compress old episodes`;
  const frequency = gt`Maintenance frequency`;
  const labels = { daily: gt`Daily`, weekly: gt`Weekly`, manual: gt`Manual` };
  return (
    <>
      <MemoryEmbeddingModelRow model={model} embeddingsOn={saved.localEmbeddings} />
      <SettingsRow
        title={embeddings}
        description={
          installed
            ? gt`Meaning-based search uses CPU and memory on this environment.`
            : gt`Install the local model before enabling embeddings.`
        }
        control={
          <Switch
            aria-label={embeddings}
            checked={draft.localEmbeddings}
            disabled={disabled || (!draft.localEmbeddings && !installed)}
            onCheckedChange={(checked) =>
              change({ localEmbeddings: checked, semanticDedup: checked && draft.semanticDedup })
            }
          />
        }
      />
      <SettingsRow
        title={dedup}
        description={gt`Requires local embeddings. Comparing similar memories increases maintenance work.`}
        control={
          <Switch
            aria-label={dedup}
            checked={draft.semanticDedup}
            disabled={disabled || !draft.localEmbeddings || !installed}
            onCheckedChange={(checked) => change({ semanticDedup: checked })}
          />
        }
      />
      <SettingsRow
        title={compress}
        description={
          data.supportsColdCompression
            ? gt`Trades processing time for less disk use during maintenance.`
            : gt`Unavailable in this environment.`
        }
        control={
          <Switch
            aria-label={compress}
            checked={draft.coldCompression}
            disabled={disabled || !data.supportsColdCompression}
            onCheckedChange={(checked) => change({ coldCompression: checked })}
          />
        }
      />
      <SettingsRow
        title={gt`Raw observation retention`}
        description={gt`Automatic deletion is unavailable. Observations are kept.`}
      />
      <SettingsRow
        title={frequency}
        description={gt`Manual turns off scheduled maintenance. This screen cannot run it on demand.`}
        control={
          <Select
            disabled={disabled}
            value={draft.maintenance}
            onValueChange={(value) => {
              if (value === "daily" || value === "weekly" || value === "manual")
                change({ maintenance: value });
            }}
          >
            <SelectTrigger aria-label={frequency}>
              <SelectValue>{() => labels[draft.maintenance]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(["daily", "weekly", "manual"] as const).map((key) => (
                <SelectItem key={key} value={key}>
                  {labels[key]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`Changes affect future access in this environment. Memory may be briefly unavailable during restart.`}
        control={
          !canWrite ? (
            gt`Read only`
          ) : status === "failed" ? (
            <Button onClick={refresh}>{gt`Refresh`}</Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy || !dirty}
                onClick={() => {
                  edit(saved);
                  show("idle");
                }}
              >{gt`Discard`}</Button>
              <Button
                disabled={busy || !dirty || (draft.localEmbeddings && !installed)}
                onClick={() => void apply()}
              >{gt`Apply`}</Button>
            </div>
          )
        }
      />
      {status === "failed" ? (
        <p role="alert">{gt`Could not confirm the result. Check the status before trying again.`}</p>
      ) : (
        <p role="status">{busy ? gt`Saving…` : status === "applied" ? gt`Saved` : null}</p>
      )}
    </>
  );
}
