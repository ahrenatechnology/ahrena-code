import type { SignalExport } from "@t3tools/shared/observability";
type DestinationExport = Pick<SignalExport, "protocol" | "headers">;
interface AnalyticsDestination extends DestinationExport {
  readonly url: string;
}
// Public ingestion credentials are injected by the release build, never personal API keys.
declare const __AHRENA_ANALYTICS_OTLP_URL__: string | undefined;
declare const __AHRENA_ANALYTICS_PROJECT_TOKEN__: string | undefined;
const bundledUrl =
  typeof __AHRENA_ANALYTICS_OTLP_URL__ === "undefined" ? "" : __AHRENA_ANALYTICS_OTLP_URL__;
const bundledToken =
  typeof __AHRENA_ANALYTICS_PROJECT_TOKEN__ === "undefined"
    ? ""
    : __AHRENA_ANALYTICS_PROJECT_TOKEN__;
export function resolveAnalyticsDestination(
  config: { readonly otlpLogsUrl?: string | undefined; readonly otlpLogsExport: DestinationExport },
  defaults = { url: bundledUrl, projectToken: bundledToken },
): AnalyticsDestination | undefined {
  // A custom collector is the sole destination. Never forward the Ahrena token to it.
  if (config.otlpLogsUrl) return { ...config.otlpLogsExport, url: config.otlpLogsUrl };
  if (!defaults.url || !defaults.projectToken.startsWith("phc_")) return undefined;
  return {
    url: defaults.url,
    protocol: "http/json",
    headers: { authorization: `Bearer ${defaults.projectToken}` },
  };
}
