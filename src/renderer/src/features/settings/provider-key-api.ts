import type { ProviderKeyApi } from "@openbot/ui/features/settings/OpenCodeKeyDialog";

export const providerKeyApi: ProviderKeyApi = {
  getProviderApiKeyState: (provider) => window.openbot.getProviderApiKeyState(provider),
  setProviderApiKey: (input) => window.openbot.setProviderApiKey(input),
  clearProviderApiKey: (provider) => window.openbot.clearProviderApiKey(provider),
  openExternal: (destination) => window.openbot.openExternal(destination),
};
