import type { AgentProviderId, AgentStatus } from "@marion/contracts/ipc";
import { createMemo } from "solid-js";

const LEGACY_SHOW_OPENCODE_KEY = "marion:show-opencode";

export function createHiddenProviders(status: () => AgentStatus): () => readonly AgentProviderId[] {
  return createMemo(() => (status().providers ?? []).filter((row) => row.hidden === true).map((row) => row.id));
}

function readLegacyShowOpenCode(): string | null {
  try {
    return window.localStorage.getItem(LEGACY_SHOW_OPENCODE_KEY);
  } catch {
    return null;
  }
}

function forgetLegacyShowOpenCode(): void {
  try {
    window.localStorage.removeItem(LEGACY_SHOW_OPENCODE_KEY);
  } catch {
    return;
  }
}

export async function moveLegacyOpenCodeVisibility(save: (hidden: boolean) => Promise<unknown>): Promise<void> {
  const stored = readLegacyShowOpenCode();
  if (stored === null) return;
  await save(stored !== "true");
  forgetLegacyShowOpenCode();
}
