import type {
  AgentAccessLevels,
  WorkflowDetail,
  WorkflowGitHubHistory,
  WorkflowSummary,
  WorkflowVersion,
} from "@openbot/contracts/ipc";
import type { WorkflowRunView } from "@openbot/ui/features/workflows/workflow-run-view";

export interface StoredWorkflow {
  detail: WorkflowDetail;
  runs: WorkflowRunView;
  versions: readonly WorkflowVersion[];
  github: WorkflowGitHubHistory;
}

export interface HostCache {
  library: readonly WorkflowSummary[];
  workflows: Map<string, StoredWorkflow>;
  last?: string;
  levels?: AgentAccessLevels | null;
}

export const workflowCache = new Map<string, HostCache>();
let cacheAccount: string | null = null;

export function keepCachedWorkflows(accountId: string): void {
  if (accountId === cacheAccount) return;
  workflowCache.clear();
  cacheAccount = accountId;
}
