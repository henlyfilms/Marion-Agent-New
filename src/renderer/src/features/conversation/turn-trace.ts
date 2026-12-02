import type { AgentProfile } from "@marion/ui/data";
import type { AgentStepsTrace } from "@marion/ui/features/conversation/AgentSteps";
import { useText } from "@marion/ui/text";
import { currentDevicePlatform } from "../../send-shortcut-preference";
import type { createTurnSteps } from "./turn-steps";

export function useTurnTrace(deps: {
  turnSteps: ReturnType<typeof createTurnSteps>;
  agentName: () => string | undefined;
  agents: () => readonly Pick<AgentProfile, "id" | "name">[];
}) {
  const { t, format, sourceText } = useText();
  const keyboard = currentDevicePlatform() === "darwin" ? "mac" : "pc";
  const nameOf = (id: string) =>
    deps.agents().find((candidate) => candidate.id === id)?.name ?? t("chat.message.agentFallback");
  const forTurn = (turnId: string | undefined, agentName?: string): AgentStepsTrace => ({
    spans: () =>
      deps.turnSteps.traceForTurn(turnId, {
        agent: agentName ?? deps.agentName() ?? t("chat.message.agentFallback"),
        thinking: t("chat.trace.step.thinking"),
        answer: t("chat.trace.step.answer"),
        progress: sourceText,
        message: (agents) => t("chat.trace.step.message", { agents }),
        subagent: (title) => t("chat.trace.step.subagent", { title }),
        reply: t("chat.trace.step.reply"),
        agentNames: (ids) => format.list(ids.map(nameOf)),
      }),
    keyboard,
  });
  return {
    forTurn,
    above: (messageId: string | undefined, agentName?: string) =>
      forTurn(deps.turnSteps.turnOfAnswer(messageId), agentName),
  };
}
