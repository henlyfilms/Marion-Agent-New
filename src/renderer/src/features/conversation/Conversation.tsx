import { onCleanup } from "solid-js";
import { ConversationView } from "./ConversationView";
import { useConversationController } from "./conversation-controller-context";
import type { ConversationProps } from "./conversation-types";

export { createConversationController } from "./conversation-controller";

export function Conversation(props: ConversationProps) {
  const controller = useConversationController();

  onCleanup(() => {
    controller.stopComposerTyping();
    controller.setComposerFocusRequest(0);
  });

  return <ConversationView {...props} />;
}
