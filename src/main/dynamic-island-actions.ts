import type { ConversationMessageSender, DynamicIslandAction, SendMessageInput } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { PromptResponder } from "../backend/agent/attention-registry";
import type { AgentLifecycleFailed } from "../backend/agent-service";

export type CriticalAction = Extract<
  DynamicIslandAction,
  { type: "answer-prompt" | "respond-approval" | "send-message" | "stop-agent" }
>;

export interface DynamicIslandActionAgent {
  respondToPrompt(
    input: { requestId: string | number; answers: Record<string, string[]> },
    responder?: PromptResponder,
  ): Effect.Effect<void, AgentLifecycleFailed>;
  respondToApproval(input: {
    requestId: string | number;
    decision: "accept" | "decline";
  }): Effect.Effect<void, AgentLifecycleFailed>;
  sendMessage(
    input: SendMessageInput,
    sender?: ConversationMessageSender,
  ): Effect.Effect<unknown, AgentLifecycleFailed>;
  interrupt(agentId: string, turnId: string): Effect.Effect<void, AgentLifecycleFailed>;
}

export const performDynamicIslandCriticalAction = Effect.fn("DynamicIsland.criticalAction")(function* (
  action: CriticalAction,
  local: DynamicIslandActionAgent,
  sender: () => ConversationMessageSender | undefined,
) {
  if (action.type === "send-message") {
    const input = { agentId: action.agentId, text: action.text, clientMessageId: action.clientMessageId };
    return yield* local.sendMessage(input, sender()).pipe(Effect.asVoid);
  }
  if (action.type === "stop-agent") return yield* local.interrupt(action.agentId, action.turnId);
  if (action.type === "answer-prompt") {
    const owner = sender();
    return yield* local.respondToPrompt(
      { requestId: action.requestId, answers: action.answers },
      { ...(owner ? { sender: owner } : {}), privileged: true },
    );
  }
  return yield* local.respondToApproval({ requestId: action.requestId, decision: action.decision });
});
