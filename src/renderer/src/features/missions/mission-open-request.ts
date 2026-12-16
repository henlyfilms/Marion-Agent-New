import { createSignal } from "solid-js";

interface MissionsOpenRequest {
  agentId: string;
  nonce: number;
}

const [request, setRequest] = createSignal<MissionsOpenRequest | null>(null);
let nonce = 0;

export const missionsOpenRequest = request;

export function requestMissionsOpen(agentId: string): void {
  nonce += 1;
  setRequest({ agentId, nonce });
}

export function finishMissionsOpenRequest(done: number): void {
  setRequest((current) => (current?.nonce === done ? null : current));
}
