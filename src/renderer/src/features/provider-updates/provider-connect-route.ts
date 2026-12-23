import { browserAddressPasteSupported } from "@marion/contracts/agent-providers";
import type { AgentProviderId } from "@marion/contracts/ipc";
import { localCodeSignInProviders } from "../servers/server-capabilities";

export type ProviderSignInMethod = "browser" | "relay" | "code" | "use-app" | "address";

export type ProviderCodeLoginMethod = Extract<ProviderSignInMethod, "relay" | "code" | "address">;

export type ProviderConnectPlace = { kind: "computer"; platform: string | undefined } | { kind: "other-computer" };

export interface ProviderConnectRoute {
  connect: ProviderSignInMethod | null;
  alternative: ProviderSignInMethod | null;
}

const NO_ROUTE: ProviderConnectRoute = { connect: null, alternative: null };

export function providerConnectRoute(
  provider: AgentProviderId,
  place: ProviderConnectPlace | null,
): ProviderConnectRoute {
  if (!place) return NO_ROUTE;
  if (place.kind === "other-computer")
    return { connect: localCodeSignInProviders("linux").includes(provider) ? "code" : null, alternative: null };
  const address = place.platform !== undefined && browserAddressPasteSupported(provider, place.platform);
  return {
    connect: "browser",
    alternative: localCodeSignInProviders(place.platform).includes(provider) ? "code" : address ? "address" : null,
  };
}
