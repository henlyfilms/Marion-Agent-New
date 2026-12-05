import type { AgentBackupModels, AgentModelChoice, CustomProviderHarness } from "@marion/contracts/ipc";
import type { AgentProvider } from "../agent-client";

export interface RoutedAgent {
  readonly id: string;
  readonly provider: AgentProvider;
  readonly model: string;
  readonly backupModels?: AgentBackupModels | undefined;
}

export interface OllamaRouteChange {
  readonly agentId: string;
  readonly provider?: "ollama";
  readonly model?: string;
  readonly backupModels?: AgentBackupModels;
}

const LEGACY_OLLAMA_HARNESS: AgentProvider = "opencode";

function endpointOfModel(model: string): string | null {
  const separator = model.indexOf("/");
  return separator > 0 ? model.slice(0, separator) : null;
}

export function routesToOllama(
  choice: { readonly provider: AgentProvider; readonly model: string },
  harnessOf: (endpointId: string) => CustomProviderHarness | null,
): boolean {
  if (choice.provider !== LEGACY_OLLAMA_HARNESS) return false;
  const endpointId = endpointOfModel(choice.model);
  return endpointId !== null && harnessOf(endpointId) === "ollama";
}

function routedChoice(
  choice: AgentModelChoice,
  harnessOf: (endpointId: string) => CustomProviderHarness | null,
): AgentModelChoice {
  return routesToOllama(choice, harnessOf) ? { ...choice, provider: "ollama" } : choice;
}

export function ollamaRouteChanges(
  agents: readonly RoutedAgent[],
  harnessOf: (endpointId: string) => CustomProviderHarness | null,
): OllamaRouteChange[] {
  return agents.flatMap((agent) => {
    const moves = routesToOllama(agent, harnessOf);
    const order = agent.backupModels?.order ?? [];
    const backupMoves = order.some((choice) => routesToOllama(choice, harnessOf));
    if (!moves && !backupMoves) return [];
    return [
      {
        agentId: agent.id,
        ...(moves ? { provider: "ollama" as const, model: agent.model } : {}),
        ...(backupMoves && agent.backupModels
          ? {
              backupModels: {
                ...agent.backupModels,
                order: order.map((choice) => routedChoice(choice, harnessOf)),
              },
            }
          : {}),
      },
    ];
  });
}
