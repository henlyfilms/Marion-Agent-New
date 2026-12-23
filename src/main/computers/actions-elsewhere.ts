import { leadingAddress } from "@marion/contracts/chat-tag-references";
import { type ChannelCommand, IPC_ENDPOINTS, LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { isPhoneValue, type PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import type { AgentDockSendAction } from "../agent-dock-window";
import type { CriticalAction } from "../dynamic-island-actions";

export type CallComputer = (computerId: string, channel: string, payload: PhoneValue) => Promise<PhoneValue>;

const { agent } = IPC_ENDPOINTS;

function requestTo(call: CallComputer, computerId: string) {
  return (channel: string, input: unknown): Promise<PhoneValue> => {
    const request = { serverId: LOCAL_SERVER_ID, payload: input };
    if (!isPhoneValue(request)) return Promise.reject(new Error("This request cannot go to another computer."));
    return call(computerId, channel, request);
  };
}

export async function performCriticalActionElsewhere(call: CallComputer, action: CriticalAction): Promise<void> {
  const request = requestTo(call, action.serverId);
  switch (action.type) {
    case "send-message": {
      const { agentId, text, clientMessageId } = action;
      await request(agent.sendMessage.channel, { agentId, text, clientMessageId });
      return;
    }
    case "stop-agent":
      await request(agent.interrupt.channel, { agentId: action.agentId, turnId: action.turnId });
      return;
    case "answer-prompt":
      await request(agent.respondToPrompt.channel, { requestId: action.requestId, answers: action.answers });
      return;
    case "respond-approval":
      await request(agent.respondToApproval.channel, { requestId: action.requestId, decision: action.decision });
  }
}

export function dockChannelCommand(channelId: string, text: string, operationId: string): ChannelCommand {
  return {
    type: "send",
    operationId,
    channelId,
    text,
    recipientAgentId: leadingAddress(text).mentions[0]?.id ?? null,
    replyToMessageId: null,
    attachmentDraftIds: [],
  };
}

export async function sendFromDockElsewhere(call: CallComputer, action: AgentDockSendAction): Promise<string | null> {
  const request = requestTo(call, action.serverId);
  const { text, clientMessageId } = action;
  if (action.type === "start-thread") {
    const task = await request(agent.startTask.channel, { agentId: action.agentId, text, clientMessageId });
    return isDynamicRecord(task) && typeof task.id === "string" ? task.id : null;
  }
  if (action.seat.kind === "channel")
    await request(agent.channelCommand.channel, dockChannelCommand(action.seat.id, text, clientMessageId));
  else {
    const { taskId } = action;
    const input = { agentId: action.seat.id, text, clientMessageId, ...(taskId === undefined ? {} : { taskId }) };
    await request(agent.sendMessage.channel, input);
  }
  return null;
}
