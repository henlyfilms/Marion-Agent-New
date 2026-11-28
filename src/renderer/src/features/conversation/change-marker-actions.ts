import type { ChangeMarkerActions } from "@openbot/ui/features/conversation/ChatActionMarker";
import { createMemo } from "solid-js";
import { agentInstructionsCalls } from "./agent-folders-port";
import type { ConversationProps } from "./conversation-types";

export function createChangeMarkerActions(
  props: Pick<ConversationProps, "server">,
  channel: boolean,
  open: { skill: (skill: { skillId: string }) => void; instructions: (agentId: string) => void },
): ChangeMarkerActions {
  const localInstructions = agentInstructionsCalls();
  const instructions = createMemo(() => (props.server !== undefined ? localInstructions : undefined));
  return {
    get onOpenSkill() {
      return open.skill;
    },
    get instructions() {
      return instructions();
    },
    get onOpenInstructions() {
      return channel || !instructions() ? undefined : open.instructions;
    },
  };
}
