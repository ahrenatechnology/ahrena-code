import type { EnvironmentSpeechModel, EnvironmentSpeechModelDownload } from "@t3tools/contracts";
import { getSpeechModelDownloadOutcome } from "@t3tools/client-runtime/voice-input";

/** The app's size figure: MiB under the label `MB`, so 886 000 000 bytes read `845 MB`. */
export const formatSize = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`;

/**
 * Why a download failed, as a closed set the Builder can read. The state layer maps a failed call to
 * one of these and sends the call's detail to error reporting; no error text or response body is a
 * prop of any component here.
 */
export type LocalModelFailureReason = "unreachable" | "verification" | "other";

export type LocalModelGroupState =
  | { readonly kind: "loading" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "ready"; readonly downloading: boolean };

export interface LocalModelOption {
  readonly value: string;
  readonly name: string;
  readonly size: number;
  readonly installed: boolean;
}

export interface LocalModelItemView {
  readonly hint: "loading" | "unsupported" | "waiting" | "installed" | "downloadable";
  readonly disabled: boolean;
  readonly icon: "check" | "download" | null;
}

export function localModelItemView(
  option: Pick<LocalModelOption, "installed">,
  state: LocalModelGroupState,
): LocalModelItemView {
  if (state.kind === "loading") return { hint: "loading", disabled: true, icon: null };
  if (state.kind === "unsupported") return { hint: "unsupported", disabled: true, icon: null };
  const icon = option.installed ? "check" : "download";
  if (state.downloading) return { hint: "waiting", disabled: true, icon };
  return { hint: option.installed ? "installed" : "downloadable", disabled: false, icon };
}

/** The two models the `Transcribe with` list names, in the order it shows them. */
const FEATURED_LOCAL_MODEL_IDS = [
  "handy-computer/whisper-large-v3-turbo-gguf",
  "handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf",
] as const;

type CatalogModel = Pick<EnvironmentSpeechModel, "id" | "name" | "size" | "state" | "active">;

export const localModelValue = (environmentId: string, modelId: string): string =>
  JSON.stringify(["local", environmentId, modelId]);

export function parseLocalModelValue(
  value: string,
): { readonly environmentId: string; readonly modelId: string } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== "local") return null;
    const [, environmentId, modelId] = parsed;
    return typeof environmentId === "string" && typeof modelId === "string"
      ? { environmentId, modelId }
      : null;
  } catch {
    return null;
  }
}

export function localModelOptions(
  environmentId: string,
  models: ReadonlyArray<CatalogModel>,
): ReadonlyArray<LocalModelOption> {
  return FEATURED_LOCAL_MODEL_IDS.flatMap((id) => {
    const model = models.find((candidate) => candidate.id === id);
    return model
      ? [
          {
            value: localModelValue(environmentId, id),
            name: model.name,
            size: model.size,
            installed: model.state === "installed",
          },
        ]
      : [];
  });
}

/** The trigger names the active model only when the list names it; any other reads as its environment. */
export function activeFeaturedModel<M extends CatalogModel>(models: ReadonlyArray<M>): M | null {
  const active = models.find((model) => model.active && model.state === "installed");
  return active && FEATURED_LOCAL_MODEL_IDS.some((id) => id === active.id) ? active : null;
}

export type DownloadSettlement = "activate" | "select" | "pending" | "cancelled" | "failed";

/**
 * How a download request ends. `pending` is a response that still reports the model downloading:
 * the catalog's progress poll settles it. `select` is a model on disk that the environment did
 * not make active.
 */
export function settleDownload(
  download: EnvironmentSpeechModelDownload,
  modelId: string,
  cancelRequested: boolean,
): DownloadSettlement {
  const outcome = getSpeechModelDownloadOutcome(download, modelId);
  if (outcome === "already-selected") return "activate";
  if (outcome === "needs-selection") return "select";
  if (cancelRequested || download.cancelled === true) return "cancelled";
  const state = download.models.find((model) => model.id === modelId)?.state;
  return state === "downloading" || state === "verifying" ? "pending" : "failed";
}

const TRANSPORT_FAILURE_TAGS: ReadonlySet<string> = new Set([
  "HttpClientError",
  "RequestError",
  "TimeoutError",
  "SocketError",
]);

/** Maps a failed call to the closed set the Builder reads; the call's own text never reaches the screen. */
export function downloadFailureReason(error: unknown): LocalModelFailureReason {
  const tag =
    typeof error === "object" && error !== null && "_tag" in error ? error["_tag"] : undefined;
  return typeof tag === "string" && TRANSPORT_FAILURE_TAGS.has(tag) ? "unreachable" : "other";
}
