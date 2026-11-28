export const WEBHOOK_RELAY_CONNECTIONS = ["not-set-up", "connecting", "connected", "unauthorized", "offline"] as const;

export type WebhookRelayConnection = (typeof WEBHOOK_RELAY_CONNECTIONS)[number];

export interface WebhookRelayStatus {
  configured: boolean;
  connected: boolean;
  url: string | null;
  connection: WebhookRelayConnection;
}

export interface SaveWebhookRelayInput {
  url: string;
  token: string | null;
}
