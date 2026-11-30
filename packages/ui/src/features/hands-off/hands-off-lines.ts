import type { AgentApproval } from "@marion/contracts/ipc";
import { speechTextFromMarkdown } from "@marion/contracts/speech-text";
import type { AppTextKey } from "@marion/i18n";
import type { AgentMessage } from "@marion/ui/data";

export interface HandsOffLines {
  readonly owner: string | null;
  readonly agent: string | null;
}

function spokenText(message: AgentMessage): boolean {
  return (
    message.senderAgentId === undefined &&
    message.actionMarker === undefined &&
    (message.kind === undefined || message.kind === "text") &&
    message.itemType !== "commentary" &&
    message.body.trim() !== ""
  );
}

export function handsOffLines(messages: readonly AgentMessage[]): HandsOffLines {
  let owner: string | null = null;
  let agent: string | null = null;
  for (let index = messages.length - 1; index >= 0 && (owner === null || agent === null); index -= 1) {
    const message = messages[index];
    if (!message || !spokenText(message)) continue;
    if (message.author === "you") owner ??= message.body.trim();
    else agent ??= speechTextFromMarkdown(message.body).trim() || message.body.trim();
  }
  return { owner, agent };
}

export function handsOffApprovalRequest(approval: AgentApproval): AppTextKey {
  if (approval.kind === "command") return "conversation.handsOff.approval.request.command";
  if (approval.kind === "file-change") return "conversation.handsOff.approval.request.fileChange";
  return "conversation.handsOff.approval.request.permissions";
}

export function handsOffApprovalKey(approval: AgentApproval): string {
  return `${approval.agentId}\n${String(approval.requestId)}`;
}
