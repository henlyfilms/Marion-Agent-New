import { IPC_ENDPOINTS, type MarionCodeStatus } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import type { PhoneCodeSite } from "./phone-code-origins";
import type { PhoneCodeSettings } from "./phone-code-proxy";
import type { PhoneLocalChannel } from "./phone-server";

export interface PhoneCodeService {
  readonly status: () => Effect.Effect<MarionCodeStatus>;
  readonly ensureStarted: () => Effect.Effect<MarionCodeStatus>;
  readonly restart: () => Effect.Effect<MarionCodeStatus>;
}

export interface PhoneCodeChannelOptions {
  readonly marionCode: () => PhoneCodeService | null;
  readonly settings: () => PhoneCodeSettings;
  readonly site: (phoneHost: string | null) => Promise<PhoneCodeSite | null>;
}

export function phoneMarionCodeStatus(
  status: MarionCodeStatus,
  site: PhoneCodeSite | null,
  settings: PhoneCodeSettings,
): MarionCodeStatus {
  if (!settings.marionCode)
    return { state: "error", url: null, error: sourceText("error.connector.phoneMarionCodeOff") };
  if (status.state !== "ready") return { state: status.state, url: null, error: status.error };
  if (site === null)
    return { state: "error", url: null, error: sourceText("error.connector.phoneMarionCodeNoAddress") };
  const url = settings.terminal ? `${site.codeOrigin}/` : `${site.codeOrigin}/?hostTerminal=off`;
  return { state: "ready", url, error: null };
}

const MARION_CODE_ENDPOINTS = IPC_ENDPOINTS.marionCode;

const STOPPED: MarionCodeStatus = { state: "stopped", url: null, error: null };

export function phoneMarionCodeChannels(
  options: PhoneCodeChannelOptions,
): (channel: string) => PhoneLocalChannel | null {
  const answer = (read: (service: PhoneCodeService) => Effect.Effect<MarionCodeStatus>): PhoneLocalChannel => {
    return async (_payload, phoneHost) => {
      const settings = options.settings();
      const service = options.marionCode();
      const status = !settings.marionCode || service === null ? STOPPED : await Effect.runPromise(read(service));
      return phoneMarionCodeStatus(status, await options.site(phoneHost), settings);
    };
  };
  const channels = new Map<string, PhoneLocalChannel>([
    [MARION_CODE_ENDPOINTS.getStatus.channel, answer((service) => service.status())],
    [MARION_CODE_ENDPOINTS.ensureStarted.channel, answer((service) => service.ensureStarted())],
    [MARION_CODE_ENDPOINTS.restart.channel, answer((service) => service.restart())],
    [MARION_CODE_ENDPOINTS.pickFolder.channel, async () => null],
  ]);
  return (channel) => channels.get(channel) ?? null;
}
