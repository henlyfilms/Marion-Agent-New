import type { CustomProvidersDesktopApi, MarionDesktopApi } from "@marion/contracts/ipc";
import type { ProviderDetectionCalls } from "./stores/provider-detection-store";

export interface CustomProvidersPort {
  customProviders: MarionDesktopApi["customProviders"];
}

export type CustomProvidersEndpointApi = CustomProvidersDesktopApi;

export function customProvidersPort(): CustomProvidersPort {
  return window.marion;
}

interface ProviderDetectionPort {
  providerDetection: MarionDesktopApi["providerDetection"];
}

function providerDetectionPort(): ProviderDetectionPort {
  return window.marion;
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
