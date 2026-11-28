import type { AgentMessage } from "@marion/ui/data";
import { PENDING_SEND_ID_PREFIX } from "./stores/pending-send-store";

export function readerCanDeleteMessage(message: AgentMessage): boolean {
  return !(message.streaming || message.id.startsWith(PENDING_SEND_ID_PREFIX) || message.id.startsWith("ui-"));
}
