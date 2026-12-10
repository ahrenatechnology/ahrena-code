import type { PullRequestChangeBreakdown } from "@ahrena/contracts";
import { summarizeChangedFiles } from "@ahrena/shared/changedFileKind";
import type { ProviderFileStats } from "@ahrena/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
