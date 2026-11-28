import type { SaveWebhookRelayInput, WebhookRelayStatus } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { isWebhookRelayToken, normalizeWebhookRelayUrl } from "@openbot/contracts/webhook-relay-protocol";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";
import { PreferenceStore } from "./preference-file";
import type { VoiceApiKeyStore } from "./voice-api-key-store";
import type { WebhookRelayClient } from "./webhook-relay-client";

export const WEBHOOK_RELAY_SETTINGS_FILE = "webhook-relay-settings-v1.json";
export const WEBHOOK_RELAY_TOKEN_FILE = "webhook-relay-token.json";

export interface WebhookRelayPreference {
  url: string | null;
}

export class WebhookRelaySettingsFailed extends Schema.TaggedError<WebhookRelaySettingsFailed>()(
  "WebhookRelaySettingsFailed",
  { cause: Schema.Defect() },
) {}

function refused(message: string): WebhookRelaySettingsFailed {
  return new WebhookRelaySettingsFailed({ cause: new Error(message) });
}

function decodeWebhookRelayPreference(parsed: unknown): WebhookRelayPreference | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  return { url: isString(parsed.url) ? normalizeWebhookRelayUrl(parsed.url) : null };
}

export function webhookRelayPreferenceStore(path: string): PreferenceStore<WebhookRelayPreference> {
  return new PreferenceStore({ path, defaultValue: { url: null }, decode: decodeWebhookRelayPreference });
}

export interface WebhookRelaySettingsOptions {
  preference: PreferenceStore<WebhookRelayPreference>;
  token: VoiceApiKeyStore;
  client: WebhookRelayClient;
  changed: () => void;
}

export class WebhookRelaySettings {
  readonly #options: WebhookRelaySettingsOptions;

  constructor(options: WebhookRelaySettingsOptions) {
    this.#options = options;
  }

  start(): void {
    this.#apply();
  }

  status(): WebhookRelayStatus {
    return this.#options.client.status();
  }

  readonly save = Effect.fn("WebhookRelaySettings.save")(function* (
    this: WebhookRelaySettings,
    input: SaveWebhookRelayInput,
  ) {
    const url = normalizeWebhookRelayUrl(input.url);
    if (url === null) return yield* refused(sourceText("error.connector.webhookRelayUrlInvalid"));
    const token = input.token === null ? this.#options.token.get() : input.token.trim();
    if (token === null || !isWebhookRelayToken(token))
      return yield* refused(sourceText("error.connector.webhookRelayTokenInvalid"));
    yield* this.#write(url, token);
    return this.status();
  });

  readonly remove = Effect.fn("WebhookRelaySettings.remove")(function* (this: WebhookRelaySettings) {
    yield* this.#write(null, null);
    return this.status();
  });

  readonly test = Effect.fn("WebhookRelaySettings.test")(function* (this: WebhookRelaySettings) {
    return yield* this.#options.client.reconnect();
  });

  readonly #write = Effect.fn("WebhookRelaySettings.write")(function* (
    this: WebhookRelaySettings,
    url: string | null,
    token: string | null,
  ) {
    yield* Effect.all([this.#options.token.set(token), this.#options.preference.update(() => ({ url }))]).pipe(
      Effect.mapError(() => refused(sourceText("error.connector.webhookRelaySaveFailed"))),
    );
    this.#apply();
  });

  #apply(): void {
    const url = this.#options.preference.get().url;
    const token = this.#options.token.get();
    const config = url !== null && token !== null && isWebhookRelayToken(token) ? { url, token } : null;
    if (config === null && !this.#options.client.configured()) return;
    this.#options.client.configure(config);
    this.#options.changed();
  }
}
