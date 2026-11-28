import type { ProviderKeyApi } from "@marion/ui/features/settings/OpenCodeKeyDialog";

export const providerKeyApi: ProviderKeyApi = {
  getProviderApiKeyState: (provider) => window.marion.getProviderApiKeyState(provider),
  setProviderApiKey: (input) => window.marion.setProviderApiKey(input),
  clearProviderApiKey: (provider) => window.marion.clearProviderApiKey(provider),
  openExternal: (destination) => window.marion.openExternal(destination),
};
