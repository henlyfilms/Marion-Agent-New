import type { PullRequestChangeBreakdown } from "@marion-code/contracts";
import { summarizeChangedFiles } from "@marion-code/shared/changedFileKind";
import type { ProviderFileStats } from "@marion-code/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
