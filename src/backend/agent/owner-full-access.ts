import { type AgentAccess, workspaceAccessEnforced } from "@marion/contracts/ipc";

let fullAccessSource: () => boolean = () => false;

export function setOwnerFullAccessSource(source: () => boolean): void {
  fullAccessSource = source;
}

export function ownerFullAccess(): boolean {
  return fullAccessSource();
}

export function agentWorkspaceConfined(agent: { access?: AgentAccess | undefined }): boolean {
  return !ownerFullAccess() && workspaceAccessEnforced(agent);
}
