import { type AgentApproval, LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import type { AgentProfile } from "@marion/ui/data";
import type { VoicePhase } from "@marion/ui/features/conversation/VoicePill";
import { HandsOffView } from "@marion/ui/features/hands-off/HandsOffView";
import { handsOffApprovalKey, handsOffApprovalRequest } from "@marion/ui/features/hands-off/hands-off-lines";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, onCleanup, untrack } from "solid-js";
import { useTurns } from "../../turns";
import { useHandsOffEntry } from "../hands-off/hands-off-entry";
import { announceAloud } from "../speech/speech-replies";
import { useConversationViewScope } from "./conversation-scope";

export interface HandsOffConversation {
  phase: () => VoicePhase;
  muted: () => boolean;
  levels: () => readonly number[];
  error: () => string | null;
  downloadProgress: () => number | null;
  toggleMute: () => void;
  interrupt: () => void;
}

export function ConversationHandsOff(paneProps: { conversation: HandsOffConversation; agent: AgentProfile }) {
  const { t } = useText();
  const { props, exitHandsOff } = useConversationViewScope();
  const { approvals, respondToApprovalRequest } = useTurns();
  const { changeLead } = useHandsOffEntry();
  const conversation = untrack(() => paneProps.conversation);
  const speaker = untrack(() => ({ serverId: props.server?.id ?? LOCAL_SERVER_ID, agentId: paneProps.agent.id }));
  const agentName = (agentId: string) =>
    props.agents.find((agent) => agent.id === agentId)?.name ?? paneProps.agent.name;
  const pending = createMemo(() => {
    const leadId = paneProps.agent.id;
    const list = approvals();
    return [...list.filter((approval) => approval.agentId === leadId), ...list.filter((a) => a.agentId !== leadId)];
  });
  const approvalView = createMemo(() => {
    const [first, ...rest] = pending();
    return first ? { approval: first, agentName: agentName(first.agentId), more: rest.length } : null;
  });
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const announced = new Set<string>();
  function announce(approval: AgentApproval): void {
    const text = t("conversation.handsOff.approval.announce", {
      name: agentName(approval.agentId),
      request: t(handsOffApprovalRequest(approval)),
    });
    const pausedListening = conversation.phase() === "listening" && !conversation.muted();
    if (pausedListening) conversation.toggleMute();
    void announceAloud(speaker, text).finally(() => {
      if (pausedListening && !disposed && conversation.muted()) conversation.toggleMute();
    });
  }
  createEffect(pending, (list) => {
    for (const approval of list) {
      const key = handsOffApprovalKey(approval);
      if (announced.has(key)) continue;
      announced.add(key);
      announce(approval);
    }
  });
  return (
    <HandsOffView
      agent={paneProps.agent}
      agents={props.agents}
      onChangeLead={changeLead}
      phase={conversation.phase()}
      muted={conversation.muted()}
      levels={conversation.levels()}
      error={conversation.error()}
      downloadProgress={conversation.downloadProgress()}
      messages={props.messages}
      approval={approvalView()}
      onApprove={(approval) => respondToApprovalRequest(approval.agentId, approval.requestId, "accept")}
      onDecline={(approval) => respondToApprovalRequest(approval.agentId, approval.requestId, "decline")}
      onToggleMute={conversation.toggleMute}
      onInterrupt={conversation.interrupt}
      onExit={exitHandsOff}
    />
  );
}
