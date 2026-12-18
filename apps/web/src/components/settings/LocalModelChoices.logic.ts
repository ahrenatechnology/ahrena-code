/** The app's size figure: MiB under the label `MB`, so 886 000 000 bytes read `845 MB`. */
export const formatSize = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`;

/**
 * Why a download failed, as a closed set the Builder can read. The state layer maps a failed call to
 * one of these and sends the call's detail to error reporting; no error text or response body is a
 * prop of any component here.
 */
export type LocalModelFailureReason = "unreachable" | "verification" | "other";

export type LocalModelGroupState =
  /** The environment's catalog is still loading: the hint is a skeleton. */
  | { readonly kind: "loading" }
  /** The host cannot run local models. */
  | { readonly kind: "unsupported" }
  /** `downloading`: a download runs, and the controls allow one at a time. */
  | { readonly kind: "ready"; readonly downloading: boolean };

export interface LocalModelOption {
  /** The `Select` item value, which the state layer maps back to a destination and a model. */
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
