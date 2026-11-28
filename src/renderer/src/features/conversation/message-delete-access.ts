import type { AgentMessage } from "@openbot/ui/data";
import { PENDING_SEND_ID_PREFIX } from "./stores/pending-send-store";

export function readerCanDeleteMessage(
  message: AgentMessage,
  access: { deleteAny: boolean; isOwnSender: (senderId: string) => boolean },
): boolean {
  if (message.streaming || message.id.startsWith(PENDING_SEND_ID_PREFIX) || message.id.startsWith("ui-")) return false;
  if (access.deleteAny) return true;
  const sender = message.author === "you" ? message.senderMember : undefined;
  return sender !== undefined && access.isOwnSender(sender.id);
}
