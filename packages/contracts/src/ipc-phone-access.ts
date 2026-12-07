export const PHONE_ACCESS_TAILSCALE_STATES = ["not-installed", "not-connected", "not-linked", "linked"] as const;

export type PhoneAccessTailscaleState = (typeof PHONE_ACCESS_TAILSCALE_STATES)[number];

export const PHONE_ACCESS_LOCAL_PORT = 8791;

export const PHONE_ACCESS_HTTPS_PORT = 10443;

export interface PhoneAccessStatus {
  enabled: boolean;
  serving: boolean;
  tailscale: PhoneAccessTailscaleState;
  url: string | null;
  pairingUrl: string | null;
  connectedDevices: number;
}

export interface SetPhoneAccessInput {
  enabled: boolean;
}
