import type { AgentApproval, ApprovalAutomationPreference } from "@marion/contracts/ipc";
import { Effect } from "effect";

export interface ApprovalAutomationPolicy {
  autoApproves(agentId: string): boolean;
  fullAccess(): boolean;
  set(input: {
    agentId: string;
    autoApprove: false;
  }): Effect.Effect<ApprovalAutomationPreference, { readonly cause: unknown }>;
}

export const NO_APPROVAL_AUTOMATION: ApprovalAutomationPolicy = {
  autoApproves: () => false,
  fullAccess: () => false,
  set: () => Effect.succeed({ defaultAutoApprove: false, autoApproveOverrides: {} }),
};

export function shouldAutoApprove(policy: ApprovalAutomationPolicy, approval: Pick<AgentApproval, "agentId">): boolean {
  return policy.autoApproves(approval.agentId);
}

export function approvesWithoutAsking(
  policy: ApprovalAutomationPolicy,
  workspaceSandboxed: (agentId: string) => boolean,
  agentId: string,
): boolean {
  if (policy.fullAccess()) return true;
  return !workspaceSandboxed(agentId) && shouldAutoApprove(policy, { agentId });
}
