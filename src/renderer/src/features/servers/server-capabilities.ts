import {
  AGENT_PROVIDERS,
  type AgentProviderId,
  agentProviderDescriptor,
  pasteCodeSignInSupported,
} from "@marion/contracts/ipc";

export function localCodeSignInProviders(platform: string | undefined): readonly AgentProviderId[] {
  const paste = platform !== undefined && pasteCodeSignInSupported(platform);
  return AGENT_PROVIDERS.filter((provider) => {
    const descriptor = agentProviderDescriptor(provider);
    const codeSignIn = descriptor.localCodeSignIn;
    return codeSignIn === "device" || (codeSignIn === "paste" && paste);
  });
}

export const PROVIDER_SEARCH_NAMES: readonly string[] = AGENT_PROVIDERS.filter((provider) => provider !== "acp").map(
  (provider) => agentProviderDescriptor(provider).displayName,
);
