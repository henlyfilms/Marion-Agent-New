import { createStore } from "solid-js";

const HANDS_OFF_LEAD_STORAGE_KEY = "marion:hands-off-lead";

let unsavedLead: string | null | undefined;

function readChosenLead(): string | null {
  if (unsavedLead !== undefined) return unsavedLead;
  try {
    return window.localStorage.getItem(HANDS_OFF_LEAD_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeChosenLead(agentId: string): void {
  try {
    window.localStorage.setItem(HANDS_OFF_LEAD_STORAGE_KEY, agentId);
    unsavedLead = undefined;
  } catch {
    unsavedLead = agentId;
  }
}

const [state, setState] = createStore<{ agentId: string | null; chosenLeadId: string | null }>({
  agentId: null,
  chosenLeadId: typeof window === "undefined" ? null : readChosenLead(),
});

export interface HandsOffLeadCandidate {
  readonly id: string;
  readonly executive?: boolean | undefined;
}

export function handsOffLeadId(agents: readonly HandsOffLeadCandidate[], chosenId: string | null): string | null {
  if (chosenId !== null && agents.some((agent) => agent.id === chosenId)) return chosenId;
  return agents.find((agent) => agent.executive === true)?.id ?? agents[0]?.id ?? null;
}

export function handsOffAgentId(): string | null {
  return state.agentId;
}

export function chosenHandsOffLead(): string | null {
  return state.chosenLeadId;
}

export function startHandsOff(agentId: string): void {
  setState((draft) => {
    draft.agentId = agentId;
  });
}

export function chooseHandsOffLead(agentId: string): void {
  writeChosenLead(agentId);
  setState((draft) => {
    draft.chosenLeadId = agentId;
    if (draft.agentId !== null) draft.agentId = agentId;
  });
}

export function endHandsOff(): void {
  setState((draft) => {
    draft.agentId = null;
  });
}
