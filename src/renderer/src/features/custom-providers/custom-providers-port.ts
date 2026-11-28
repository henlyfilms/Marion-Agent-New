import type { CustomProvidersDesktopApi, OpenBotDesktopApi } from "@openbot/contracts/ipc";
import type { ProviderDetectionCalls } from "./stores/provider-detection-store";

export interface CustomProvidersPort {
  customProviders: OpenBotDesktopApi["customProviders"];
}

export type CustomProvidersEndpointApi = CustomProvidersDesktopApi;

export function customProvidersPort(): CustomProvidersPort {
  return window.openbot;
}

interface ProviderDetectionPort {
  providerDetection: OpenBotDesktopApi["providerDetection"];
}

function providerDetectionPort(): ProviderDetectionPort {
  return window.openbot;
}

export function desktopProviderDetectionCalls(serverId: string): ProviderDetectionCalls {
  const api = () => providerDetectionPort().providerDetection;
  return {
    scanModelServers: () => api().scanModelServers(serverId),
    scanAgents: () => api().scanAgents(serverId),
    discoverModels: (input) => api().discoverModels(input, serverId),
    getSettings: () => api().getSettings(serverId),
    setSettings: (settings) => api().setSettings(settings, serverId),
  };
}
