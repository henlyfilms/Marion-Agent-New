import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { chooseHandsOffLead, chosenHandsOffLead, handsOffLeadId, startHandsOff } from "./hands-off-state";

export function useHandsOffEntry() {
  const { agentList } = useAgents();
  const { selectAgent } = useNavigation();
  const leadId = () => handsOffLeadId(agentList(), chosenHandsOffLead());
  function enter(): boolean {
    const agentId = leadId();
    if (agentId === null || !selectAgent(agentId)) return false;
    startHandsOff(agentId);
    return true;
  }
  function changeLead(agentId: string): void {
    if (!agentList().some((agent) => agent.id === agentId) || !selectAgent(agentId)) return;
    chooseHandsOffLead(agentId);
  }
  return { available: () => leadId() !== null, enter, changeLead };
}
