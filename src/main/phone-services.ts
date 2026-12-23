import { hostname } from "node:os";
import { join } from "node:path";
import {
  type AgentEvent,
  IPC_ENDPOINTS,
  LOCAL_SERVER_ID,
  type MarionCodeStatus,
  PHONE_ACCESS_HTTPS_PORT,
  PHONE_ACCESS_LOCAL_PORT,
  PHONE_MARION_CODE_HTTPS_PORT,
  PHONE_MARION_CODE_LOCAL_PORT,
  type PhoneAccessStatus,
} from "@marion/contracts/ipc";
import { phoneScopedAgentEvent } from "@marion/contracts/phone-wire";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { nativeImage } from "electron";
import type { AgentService } from "../backend/agent-service";
import { runCauseEffect } from "../backend/effect-boundary";
import type { LocalPerson } from "./local-person";
import { createIMessageSender } from "./phone-access/imessage-sender";
import {
  PHONE_ACCESS_SETTINGS_FILE,
  PHONE_ACCESS_TOKEN_FILE,
  PhoneAccess,
  phoneAccessPreferenceStore,
} from "./phone-access/phone-access";
import { PHONE_ALERT_SETTINGS_FILE, phoneAlertSettingsStore } from "./phone-access/phone-alert-settings";
import { PhoneAlerts } from "./phone-access/phone-alerts";
import {
  type PhoneCodeService,
  phoneMarionCodeChannels,
  phoneMarionCodeStatus,
} from "./phone-access/phone-code-channels";
import { codeSiteForPhoneHost } from "./phone-access/phone-code-origins";
import { type PhoneCodeConnection, PhoneCodeProxy } from "./phone-access/phone-code-proxy";
import { iconSizeFor, type PhoneImageRequest, placeOnBackground } from "./phone-access/phone-images";
import { type PhoneResyncEvent, PhoneServer, type PhoneServerOptions } from "./phone-access/phone-server";
import {
  knownPushServiceHost,
  PHONE_PUSH_SUBSCRIPTIONS_FILE,
  PushSubscriptionStore,
} from "./phone-access/push-subscriptions";
import { createTailscaleAdapter } from "./phone-access/tailscale-adapter";
import { runsAsServer } from "./server-mode";
import type { PhoneReply } from "./trusted-ipc";
import { type VoiceApiKeyCipher, VoiceApiKeyStore } from "./voice-api-key-store";

const logger = createMarionLogger("phone-services");

const PHONE_NTFY_TOKEN_FILE = "phone-ntfy-token.json";
const PHONE_PUSH_KEYS_FILE = "phone-push-keys.json";
const VAPID_SUBJECT = "https://marionberry.app";
const RESYNC_PAGE_SIZE = 50;
const DEVELOPMENT_TAILSCALE_CLI_VARIABLE = "MARION_DEV_TAILSCALE_CLI";

export interface PhoneServicesOptions {
  userDataDirectory: string;
  rendererDirectory: string;
  isPackaged: boolean;
  cipher: VoiceApiKeyCipher;
  iconFile: string | null;
  invoke: (channel: string, payload: unknown, reply: PhoneReply) => void;
  fetchResource: (url: string, range: string | null) => Promise<Response>;
  agentService: () => Pick<AgentService, "listAgents" | "getRuntimeSnapshot"> | null;
  localPerson: () => Pick<LocalPerson, "readAgentConversationPage"> | null;
  marionCode: () => PhoneMarionCode | null;
  changed: (status: PhoneAccessStatus) => void;
}

const MARION_CODE_ENDPOINTS = IPC_ENDPOINTS.marionCode;

interface PhoneMarionCode extends PhoneCodeService {
  readonly startedConnection: () => Effect.Effect<PhoneCodeConnection | null, unknown>;
}

export interface PhoneServices {
  access: PhoneAccess;
  server: PhoneServer;
  codeProxy: PhoneCodeProxy;
  alerts: PhoneAlerts;
  marionCodeChanged: (status: MarionCodeStatus) => void;
  resync: PhoneServerOptions["resync"];
}

function scoped(event: AgentEvent): PhoneResyncEvent {
  return phoneScopedAgentEvent(LOCAL_SERVER_ID, event);
}

function phoneImageRenderer(iconFile: string | null) {
  const cache = new Map<string, Buffer>();
  return async (request: PhoneImageRequest): Promise<Buffer | null> => {
    if (iconFile === null) return null;
    const key = JSON.stringify(request);
    const cached = cache.get(key);
    if (cached) return cached;
    const source = nativeImage.createFromPath(iconFile);
    if (source.isEmpty()) return null;
    const side = iconSizeFor(request);
    const icon = source.resize({ width: side, height: side, quality: "best" });
    let png: Buffer;
    if (request.kind === "icon") png = icon.toPNG();
    else {
      const width = request.kind === "maskable" ? request.size : request.width;
      const height = request.kind === "maskable" ? request.size : request.height;
      const placed = placeOnBackground(
        { premultiplied: true, width: side, height: side, bgra: icon.toBitmap() },
        width,
        height,
      );
      png = nativeImage.createFromBitmap(placed.bgra, { width, height }).toPNG();
    }
    cache.set(key, png);
    return png;
  };
}

function phoneResync(options: PhoneServicesOptions) {
  return async (agentIds: readonly string[]): Promise<readonly PhoneResyncEvent[]> => {
    const service = options.agentService();
    if (!service) return [];
    const events: PhoneResyncEvent[] = [
      scoped({ type: "agents-changed", agents: service.listAgents() }),
      scoped({ type: "runtime-snapshot", snapshot: service.getRuntimeSnapshot() }),
    ];
    const person = options.localPerson();
    if (!person) return events;
    const known = new Set(service.listAgents().map((agent) => agent.id));
    for (const agentId of agentIds) {
      if (!known.has(agentId)) continue;
      try {
        const page = await runCauseEffect(
          person.readAgentConversationPage(agentId, { type: "latest" }, RESYNC_PAGE_SIZE),
        );
        events.push(scoped({ type: "conversation-page", page }));
      } catch (error) {
        logger.warn("A chat could not be refreshed for the phone.", { agentId, error: toLogValue(error) });
      }
    }
    return events;
  };
}

function developmentTailscaleCli(isPackaged: boolean): string | null {
  if (isPackaged) return null;
  const path = process.env[DEVELOPMENT_TAILSCALE_CLI_VARIABLE]?.trim() ?? "";
  if (path.length === 0) return null;
  logger.info("Phone access uses the Tailscale command from the development setting.", { path });
  return path;
}

export async function createPhoneServices(options: PhoneServicesOptions): Promise<PhoneServices> {
  const path = (file: string) => join(options.userDataDirectory, file);
  const preference = phoneAccessPreferenceStore(path(PHONE_ACCESS_SETTINGS_FILE), options.isPackaged);
  const token = new VoiceApiKeyStore({ path: path(PHONE_ACCESS_TOKEN_FILE), cipher: options.cipher });
  const ntfyToken = new VoiceApiKeyStore({ path: path(PHONE_NTFY_TOKEN_FILE), cipher: options.cipher });
  const vapidKeys = new VoiceApiKeyStore({ path: path(PHONE_PUSH_KEYS_FILE), cipher: options.cipher });
  const alertSettings = phoneAlertSettingsStore(path(PHONE_ALERT_SETTINGS_FILE));
  const subscriptions = new PushSubscriptionStore(path(PHONE_PUSH_SUBSCRIPTIONS_FILE));
  await runCauseEffect(
    Effect.all([
      preference.load(),
      token.load(),
      ntfyToken.load(),
      vapidKeys.load(),
      alertSettings.load(),
      subscriptions.load(),
    ]),
  );
  let access: PhoneAccess | null = null;
  const publish = () => {
    if (access)
      void runCauseEffect(access.clientsChanged()).catch((error: unknown) =>
        logger.warn("The phone access status could not be shared.", toLogValue(error)),
      );
  };
  const alerts = new PhoneAlerts({
    settings: alertSettings,
    ntfyToken,
    vapidKeys,
    subscriptions,
    fetch: (url, init) => fetch(url, init),
    imessage: createIMessageSender(),
    vapidSubject: VAPID_SUBJECT,
    pushHostAllowed: knownPushServiceHost,
    now: () => Date.now(),
    subscriptionsChanged: publish,
  });
  const codeSettings = () => access?.codeSettings() ?? { marionCode: false, terminal: false };
  const codeSite = (phoneHost: string | null) => (access ? codeSiteForPhoneHost(access.codePorts(), phoneHost) : null);
  const refreshHost = async () => (access ? Effect.runPromise(access.refreshName()) : false);
  const refreshedCodeSite = async (phoneHost: string | null) => {
    const site = codeSite(phoneHost);
    if (site !== null || !(await refreshHost())) return site;
    return codeSite(phoneHost);
  };
  const codeChannels = phoneMarionCodeChannels({
    marionCode: options.marionCode,
    settings: codeSettings,
    site: refreshedCodeSite,
  });
  const codeProxy = new PhoneCodeProxy({
    sessionMatches: (value) => access?.sessionMatches(value) ?? false,
    settings: codeSettings,
    ports: () =>
      access?.codePorts() ?? {
        dnsName: null,
        phoneHttpsPort: 0,
        phoneLocalPort: null,
        codeHttpsPort: 0,
        codeLocalPort: null,
      },
    connection: async () => {
      const marionCode = options.marionCode();
      if (marionCode === null || !codeSettings().marionCode) return null;
      return Effect.runPromise(marionCode.startedConnection().pipe(Effect.orElseSucceed(() => null)));
    },
    refreshHost,
  });
  const statusEvents = async (phoneHost: string | null) => {
    const marionCode = options.marionCode();
    if (marionCode === null) return [];
    const status = await Effect.runPromise(marionCode.status());
    return [
      {
        channel: MARION_CODE_ENDPOINTS.changed.channel,
        args: [phoneMarionCodeStatus(status, codeSite(phoneHost), codeSettings())],
      },
    ];
  };
  const marionCodeChanged = (status: MarionCodeStatus) =>
    server.sendEach(MARION_CODE_ENDPOINTS.changed.channel, (phoneHost) => [
      phoneMarionCodeStatus(status, codeSite(phoneHost), codeSettings()),
    ]);
  const resync = phoneResync(options);
  const server = new PhoneServer({
    rendererDirectory: options.rendererDirectory,
    sessionMatches: (value) => access?.sessionMatches(value) ?? false,
    pair: (code) => access?.pair(code) ?? null,
    invoke: options.invoke,
    fetchResource: options.fetchResource,
    clientsChanged: publish,
    resync,
    image: phoneImageRenderer(options.iconFile),
    computer: () => (runsAsServer() ? (access?.codePorts().dnsName?.split(".")[0] ?? hostname()) : null),
    localChannel: codeChannels,
    trustedOrigin: (phoneHost) => codeSite(phoneHost)?.phoneOrigin ?? null,
    refreshHost,
    frameOrigin: async (phoneHost) => (await refreshedCodeSite(phoneHost))?.codeOrigin ?? null,
    clientEvents: statusEvents,
  });
  access = new PhoneAccess({
    preference,
    token,
    tailscale: createTailscaleAdapter(developmentTailscaleCli(options.isPackaged)),
    server,
    codeProxy,
    alerts,
    now: () => Date.now(),
    localPort: options.isPackaged ? PHONE_ACCESS_LOCAL_PORT : 0,
    httpsPort: options.isPackaged ? PHONE_ACCESS_HTTPS_PORT : PHONE_ACCESS_HTTPS_PORT + 1,
    codeLocalPort: options.isPackaged ? PHONE_MARION_CODE_LOCAL_PORT : 0,
    codeHttpsPort: options.isPackaged ? PHONE_MARION_CODE_HTTPS_PORT : PHONE_MARION_CODE_HTTPS_PORT + 1,
    changed: (status) => {
      const marionCode = options.marionCode();
      if (marionCode !== null) void Effect.runPromise(marionCode.status()).then(marionCodeChanged);
      options.changed(status);
    },
  });
  return { access, server, codeProxy, alerts, marionCodeChanged, resync };
}
