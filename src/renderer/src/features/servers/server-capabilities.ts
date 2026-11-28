import {
  AGENT_PROVIDERS,
  type AgentProviderId,
  agentProviderDescriptor,
  pasteCodeSignInSupported,
  type ServerSummary,
} from "@openbot/contracts/ipc";
import type { TeamCurrentCapability } from "@openbot/contracts/team-protocol/current";

export function remoteRoutineRecovery(_server: ServerSummary | undefined): boolean {
  return false;
}

export function serverSendsWebhookTests(server: ServerSummary | undefined): boolean {
  return server !== undefined;
}

export function serverSetsWebhookSenderSecret(server: ServerSummary | undefined): boolean {
  return server !== undefined;
}

export function serverGivesWebhookSecretToAgent(server: ServerSummary | undefined): boolean {
  return server !== undefined;
}

export function serverCanAdminister(
  server: ServerSummary | undefined,
  _capability?: TeamCurrentCapability,
): server is ServerSummary {
  return server !== undefined;
}

export function localCodeSignInProviders(platform: string | undefined): readonly AgentProviderId[] {
  const paste = platform !== undefined && pasteCodeSignInSupported(platform);
  return AGENT_PROVIDERS.filter((provider) => {
    const descriptor = agentProviderDescriptor(provider);
    const codeSignIn = descriptor.localCodeSignIn;
    return (
      codeSignIn === "device" ||
      (codeSignIn === "paste" && paste) ||
      (platform === "win32" && descriptor.windowsCodeSignIn !== undefined)
    );
  });
}

export const PROVIDER_SEARCH_NAMES: readonly string[] = AGENT_PROVIDERS.filter((provider) => provider !== "acp").map(
  (provider) => agentProviderDescriptor(provider).displayName,
);
