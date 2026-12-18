import type { AgentProviderId } from "@marion/contracts/agent-providers";
import { Effect } from "effect";
import type { MarionCodeClient } from "./marion-code-client";

const MARION_CODE_DRIVERS = {
  claude: "claudeAgent",
  codex: "codex",
  antigravity: "antigravity",
  opencode: "opencode",
  ollama: "ollama",
  pi: "pi",
  muse: "muse",
} as const satisfies Partial<Record<AgentProviderId, string>>;

export function switchedOffForMarionCode(
  notShown: readonly AgentProviderId[],
  runningBuilders: readonly AgentProviderId[],
): readonly AgentProviderId[] {
  return notShown.filter((provider) => !runningBuilders.includes(provider));
}

export function sendMarionCodeProviderSwitches(
  client: Pick<MarionCodeClient, "setProviderEnabled">,
  switchedOff: readonly AgentProviderId[],
) {
  return Effect.forEach(
    Object.entries(MARION_CODE_DRIVERS),
    ([provider, driver]) => client.setProviderEnabled(driver, !switchedOff.some((off) => off === provider)),
    { discard: true },
  );
}
