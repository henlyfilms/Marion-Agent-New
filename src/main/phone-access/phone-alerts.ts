import { createHash } from "node:crypto";
import type {
  PhoneAlertChannel,
  PhoneAlertDelivery,
  PhoneAlertKind,
  PhoneAlertSettings,
  PhoneDeepLink,
  PhonePushSubscriptionInput,
  SetPhoneAlertSettingsInput,
  UrgentAlert,
  UrgentAlertReport,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { type SourceMessages, sourceText } from "@marion/i18n/source";

type SourceTextKey = keyof SourceMessages;

import { createMarionLogger, registerSecretValue, toLogValue } from "@marion/logging";
import { Effect, Schema } from "effect";
import type { PreferenceStore } from "../preference-file";
import type { VoiceApiKeyStore } from "../voice-api-key-store";
import { alertHeaderText, refusedAnswerText } from "./alert-http";
import { type StoredPhoneAlertSettings, settingsProblem, storedFromInput } from "./phone-alert-settings";
import { type PushSubscriptionStore, pushEndpointAllowed, pushKeysValid } from "./push-subscriptions";
import {
  buildWebPushRequest,
  generateVapidKeys,
  isValidVapidKeys,
  type VapidKeys,
  type WebPushTarget,
} from "./web-push";

const logger = createMarionLogger("phone-alerts");

const TITLE_LIMIT = 120;
const BODY_LIMIT = 240;
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const SEND_TIMEOUT_MS = 15_000;
const SHORTEST_PUSH_SECRET = 8;

const KIND_TITLE = {
  "action-card": "error.connector.phoneAlertKind.actionCard",
  approval: "error.connector.phoneAlertKind.approval",
  blocked: "error.connector.phoneAlertKind.blocked",
  done: "error.connector.phoneAlertKind.done",
} as const satisfies Record<PhoneAlertKind, SourceTextKey>;

export class PhoneAlertFailed extends Schema.TaggedError<PhoneAlertFailed>()("PhoneAlertFailed", {
  cause: Schema.Defect(),
}) {}

function phoneAlertRefused(text: string): PhoneAlertFailed {
  return new PhoneAlertFailed({ cause: new Error(text) });
}

type PhoneFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface IMessageSender {
  send: (recipient: string, text: string) => Effect.Effect<void, PhoneAlertFailed>;
}

export interface PhoneAlertsOptions {
  settings: PreferenceStore<StoredPhoneAlertSettings>;
  ntfyToken: VoiceApiKeyStore;
  vapidKeys: VoiceApiKeyStore;
  subscriptions: PushSubscriptionStore;
  fetch: PhoneFetch;
  imessage: IMessageSender;
  vapidSubject: string;
  pushHostAllowed: (url: URL) => boolean;
  now: () => number;
  subscriptionsChanged: () => void;
}

interface AlertContent {
  title: string;
  body: string;
}

function clip(text: string, limit: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

function genericContent(kind: PhoneAlertKind): AlertContent {
  return { title: sourceText(KIND_TITLE[kind]), body: sourceText("error.connector.phoneAlertGenericBody") };
}

function alertContent(alert: UrgentAlert, details: boolean): AlertContent {
  if (!details) return genericContent(alert.kind);
  return {
    title: clip(alert.title, TITLE_LIMIT) || sourceText(KIND_TITLE[alert.kind]),
    body: clip(alert.body, BODY_LIMIT),
  };
}

function alertTag(alert: UrgentAlert): string {
  const source = alert.deepLink
    ? `${alert.kind}:${alert.deepLink.agentId}:${alert.deepLink.threadId ?? ""}:${alert.deepLink.channelId ?? ""}`
    : `${alert.kind}:${alert.title}`;
  return createHash("sha256").update(source).digest("base64url").slice(0, 24);
}

function delivery(
  channel: PhoneAlertChannel,
  outcome: PhoneAlertDelivery["outcome"],
  devices: number,
  detail: string | null,
): PhoneAlertDelivery {
  return { channel, outcome, devices, detail };
}

function failureText(error: unknown): string {
  if (error instanceof PhoneAlertFailed && error.cause instanceof Error) return error.cause.message;
  return sourceText("error.connector.phoneAlertUnreachable");
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid";
  }
}

function pushSecrets(target: WebPushTarget, headers: Record<string, string>, keys: VapidKeys): string[] {
  const token = /^vapid t=([^,]+)/u.exec(headers.Authorization ?? "")?.[1];
  const url = new URL(target.endpoint);
  return [
    target.endpoint,
    `${url.pathname}${url.search}`,
    ...url.pathname.split("/"),
    target.p256dh,
    target.auth,
    keys.publicKey,
    keys.privateKey,
    ...(token === undefined ? [] : [token]),
  ].filter((secret) => secret.length >= SHORTEST_PUSH_SECRET);
}

function decodeVapidKeys(text: string | null): VapidKeys | null {
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text);
    if (!isDynamicRecord(parsed) || typeof parsed.publicKey !== "string" || typeof parsed.privateKey !== "string")
      return null;
    const keys = { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
    return isValidVapidKeys(keys) ? keys : null;
  } catch {
    return null;
  }
}

export interface PushPayload {
  title: string;
  body: string;
  kind: PhoneAlertKind;
  tag: string;
  open: PhoneDeepLink | null;
}

export class PhoneAlerts {
  readonly #options: PhoneAlertsOptions;

  constructor(options: PhoneAlertsOptions) {
    this.#options = options;
  }

  get pushDevices(): number {
    return this.#options.subscriptions.count;
  }

  settings(): PhoneAlertSettings {
    const stored = this.#options.settings.get();
    return { ...stored, ntfy: { ...stored.ntfy, hasToken: this.#options.ntfyToken.get() !== null } };
  }

  readonly setSettings = Effect.fn("PhoneAlerts.setSettings")(function* (
    this: PhoneAlerts,
    input: SetPhoneAlertSettingsInput,
  ) {
    const problem = settingsProblem(input);
    if (problem === "ntfy-url") return yield* phoneAlertRefused(sourceText("error.connector.phoneAlertNtfyUrl"));
    if (problem === "ntfy-topic") return yield* phoneAlertRefused(sourceText("error.connector.phoneAlertNtfyTopic"));
    if (problem === "recipient") return yield* phoneAlertRefused(sourceText("error.connector.phoneAlertRecipient"));
    if (problem === "shape") return yield* phoneAlertRefused(sourceText("error.connector.phoneAlertSettingsInvalid"));
    const token = input.ntfy.token;
    if (token !== undefined) {
      yield* this.#options.ntfyToken
        .set(token === null || token.trim() === "" ? null : token.trim())
        .pipe(Effect.mapError(() => phoneAlertRefused(sourceText("error.connector.phoneAlertSettingsFailed"))));
    }
    yield* this.#options.settings
      .set(storedFromInput(input))
      .pipe(Effect.mapError(() => phoneAlertRefused(sourceText("error.connector.phoneAlertSettingsFailed"))));
    logger.info("Phone alert settings changed.", {
      push: input.push.enabled,
      ntfy: input.ntfy.enabled,
      imessage: input.imessage.enabled,
      showDetails: input.showDetails,
    });
    return this.settings();
  });

  readonly publicKey = Effect.fn("PhoneAlerts.publicKey")(function* (this: PhoneAlerts) {
    return (yield* this.#vapid()).publicKey;
  });

  readonly subscribe = Effect.fn("PhoneAlerts.subscribe")(function* (
    this: PhoneAlerts,
    input: PhonePushSubscriptionInput,
  ) {
    if (
      !pushEndpointAllowed(input.endpoint, this.#options.pushHostAllowed) ||
      !pushKeysValid(input.keys.p256dh, input.keys.auth)
    ) {
      logger.warn("A phone sent push details that were refused.", { host: hostOf(input.endpoint) });
      return yield* phoneAlertRefused(sourceText("error.connector.phoneAlertSubscription"));
    }
    yield* this.#options.subscriptions
      .add({ endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth }, this.#options.now())
      .pipe(Effect.mapError(() => phoneAlertRefused(sourceText("error.connector.phoneAlertSettingsFailed"))));
    logger.info("A phone turned on push alerts.", { host: hostOf(input.endpoint), devices: this.pushDevices });
    this.#options.subscriptionsChanged();
  });

  readonly unsubscribe = Effect.fn("PhoneAlerts.unsubscribe")(function* (this: PhoneAlerts, endpoint: string) {
    yield* this.#options.subscriptions
      .remove([endpoint])
      .pipe(Effect.mapError(() => phoneAlertRefused(sourceText("error.connector.phoneAlertSettingsFailed"))));
    this.#options.subscriptionsChanged();
  });

  readonly forgetDevices = Effect.fn("PhoneAlerts.forgetDevices")(function* (this: PhoneAlerts) {
    yield* this.#options.subscriptions
      .clear()
      .pipe(Effect.mapError(() => phoneAlertRefused(sourceText("error.connector.phoneAlertSettingsFailed"))));
    this.#options.subscriptionsChanged();
  });

  readonly urgentAlert = Effect.fn("PhoneAlerts.urgentAlert")(function* (this: PhoneAlerts, alert: UrgentAlert) {
    const settings = this.#options.settings.get();
    if (!settings.kinds[alert.kind]) {
      const detail = sourceText("error.connector.phoneAlertKindOff");
      return {
        deliveries: [delivery("push", "skipped", 0, detail), delivery("ntfy", "skipped", 0, detail)],
      } satisfies UrgentAlertReport;
    }
    const channelOff = sourceText("error.connector.phoneAlertChannelOff");
    const [push, ntfy] = yield* Effect.all(
      [
        settings.push.enabled
          ? this.#sendPush(alert, settings.showDetails)
          : Effect.succeed(delivery("push", "skipped", 0, channelOff)),
        settings.ntfy.enabled
          ? this.#sendNtfy(alert, settings)
          : Effect.succeed(delivery("ntfy", "skipped", 0, channelOff)),
      ],
      { concurrency: "unbounded" },
    );
    const imessage = !settings.imessage.enabled
      ? delivery("imessage", "skipped", 0, channelOff)
      : settings.imessage.onlyWhenPushFails && push.outcome === "sent" && push.devices > 0
        ? delivery("imessage", "skipped", 0, sourceText("error.connector.phoneAlertPushOnly"))
        : yield* this.#sendIMessage(alert, settings);
    const report: UrgentAlertReport = { deliveries: [push, ntfy, imessage] };
    logger.info("An urgent alert was sent.", {
      kind: alert.kind,
      push: push.outcome,
      pushDevices: push.devices,
      ntfy: ntfy.outcome,
      imessage: imessage.outcome,
    });
    return report;
  });

  readonly sendTest = Effect.fn("PhoneAlerts.sendTest")(function* (this: PhoneAlerts, channel: PhoneAlertChannel) {
    const settings = this.#options.settings.get();
    const alert: UrgentAlert = {
      kind: "done",
      title: sourceText("error.connector.phoneAlertTestTitle"),
      body: sourceText("error.connector.phoneAlertTestBody"),
      deepLink: null,
    };
    const result =
      channel === "push"
        ? yield* this.#sendPush(alert, true)
        : channel === "ntfy"
          ? yield* this.#sendNtfy(alert, { ...settings, ntfy: { ...settings.ntfy, showDetails: true } })
          : yield* this.#sendIMessage(alert, { ...settings, showDetails: true });
    logger.info("A test alert was sent.", { channel, outcome: result.outcome, devices: result.devices });
    return { deliveries: [result] } satisfies UrgentAlertReport;
  });

  readonly #vapid = Effect.fn("PhoneAlerts.vapid")(function* (this: PhoneAlerts) {
    const stored = decodeVapidKeys(this.#options.vapidKeys.get());
    const keys = stored ?? generateVapidKeys();
    registerSecretValue(keys.privateKey);
    if (stored) return keys;
    yield* this.#options.vapidKeys.set(JSON.stringify(keys)).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => logger.error("The push key could not be saved.", toLogValue(error))),
      ),
      Effect.mapError(() => phoneAlertRefused(sourceText("error.connector.phoneAlertPushKeyFailed"))),
    );
    if (this.#options.subscriptions.count > 0) yield* this.forgetDevices();
    return keys;
  });

  #post(url: string, init: RequestInit): Effect.Effect<Response, PhoneAlertFailed> {
    return Effect.tryPromise({
      try: () => this.#options.fetch(url, { ...init, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) }),
      catch: (cause) => new PhoneAlertFailed({ cause }),
    });
  }

  readonly #sendPush = Effect.fn("PhoneAlerts.sendPush")(function* (
    this: PhoneAlerts,
    alert: UrgentAlert,
    details: boolean,
  ) {
    const targets = this.#options.subscriptions.list();
    if (targets.length === 0) return delivery("push", "skipped", 0, sourceText("error.connector.phoneAlertNoDevices"));
    const keys = yield* Effect.result(this.#vapid());
    if (keys._tag === "Failure") return delivery("push", "failed", 0, failureText(keys.failure));
    const content = alertContent(alert, details);
    const tag = alertTag(alert);
    const payload: PushPayload = { ...content, kind: alert.kind, tag, open: alert.deepLink };
    const text = JSON.stringify(payload);
    const results = yield* Effect.all(
      targets.map((target) =>
        Effect.gen({ self: this }, function* () {
          const request = yield* Effect.tryPromise({
            try: () =>
              buildWebPushRequest({
                target,
                payload: text,
                keys: keys.success,
                subject: this.#options.vapidSubject,
                topic: tag,
                nowMs: this.#options.now(),
                ttlSeconds: PUSH_TTL_SECONDS,
              }),
            catch: (cause) => new PhoneAlertFailed({ cause }),
          });
          const response = yield* this.#post(request.url, {
            method: "POST",
            headers: request.headers,
            body: new Uint8Array(request.body),
          });
          const { status } = response;
          if (status >= 200 && status < 300) return { target, status };
          const answer = yield* Effect.promise(() =>
            refusedAnswerText(response, pushSecrets(target, request.headers, keys.success)),
          );
          if (status !== 404 && status !== 410)
            logger.warn("The push service refused an alert.", { host: hostOf(target.endpoint), status, answer });
          return { target, status };
        }).pipe(
          Effect.catch((error: PhoneAlertFailed) =>
            Effect.sync(() => {
              logger.warn("A push alert could not be sent.", {
                host: hostOf(target.endpoint),
                error: toLogValue(error.cause),
              });
              return { target, status: 0 };
            }),
          ),
        ),
      ),
      { concurrency: 4 },
    );
    const dead = results.filter((result) => result.status === 404 || result.status === 410);
    if (dead.length > 0) {
      logger.info("Removed push devices that no longer exist.", { count: dead.length });
      yield* this.#options.subscriptions.remove(dead.map((result) => result.target.endpoint)).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => logger.error("Dead push devices could not be removed.", toLogValue(error))),
        ),
        Effect.mapError(() => phoneAlertRefused(sourceText("error.connector.phoneAlertSettingsFailed"))),
      );
      this.#options.subscriptionsChanged();
    }
    const sent = results.filter((result) => result.status >= 200 && result.status < 300).length;
    if (sent > 0) return delivery("push", "sent", sent, null);
    const refused = results.find((result) => result.status >= 400 && result.status !== 404 && result.status !== 410);
    if (refused) {
      return delivery(
        "push",
        "failed",
        0,
        sourceText("error.connector.phoneAlertRejected", { status: String(refused.status) }),
      );
    }
    if (results.every((result) => result.status === 404 || result.status === 410))
      return delivery("push", "failed", 0, sourceText("error.connector.phoneAlertNoDevices"));
    return delivery("push", "failed", 0, sourceText("error.connector.phoneAlertUnreachable"));
  });

  readonly #sendNtfy = Effect.fn("PhoneAlerts.sendNtfy")(function* (
    this: PhoneAlerts,
    alert: UrgentAlert,
    settings: StoredPhoneAlertSettings,
  ) {
    const { serverUrl, topic, showDetails } = settings.ntfy;
    if (serverUrl === "" || topic === "")
      return delivery("ntfy", "failed", 0, sourceText("error.connector.phoneAlertNotSetUp"));
    const content = alertContent(alert, showDetails);
    const headers: Record<string, string> = {
      "Content-Type": "text/plain; charset=utf-8",
      Title: alertHeaderText(content.title),
      Priority: alert.kind === "done" ? "default" : "high",
      Tags: alert.kind === "done" ? "white_check_mark" : "warning",
    };
    const token = this.#options.ntfyToken.get();
    if (token !== null) headers.Authorization = `Bearer ${token}`;
    const sent = yield* Effect.result(
      this.#post(`${serverUrl}/${topic}`, { method: "POST", headers, body: content.body }),
    );
    if (sent._tag === "Failure") {
      logger.warn("An ntfy alert could not be sent.", {
        host: hostOf(serverUrl),
        error: toLogValue(sent.failure.cause),
      });
      return delivery("ntfy", "failed", 0, sourceText("error.connector.phoneAlertUnreachable"));
    }
    const status = sent.success.status;
    if (status >= 200 && status < 300) return delivery("ntfy", "sent", 1, null);
    const answer = yield* Effect.promise(() => refusedAnswerText(sent.success, [token, topic]));
    logger.warn("The ntfy server refused an alert.", { host: hostOf(serverUrl), status, answer });
    return delivery("ntfy", "failed", 0, sourceText("error.connector.phoneAlertRejected", { status: String(status) }));
  });

  readonly #sendIMessage = Effect.fn("PhoneAlerts.sendIMessage")(function* (
    this: PhoneAlerts,
    alert: UrgentAlert,
    settings: StoredPhoneAlertSettings,
  ) {
    const recipient = settings.imessage.recipient;
    if (recipient === "") return delivery("imessage", "failed", 0, sourceText("error.connector.phoneAlertNotSetUp"));
    const content = alertContent(alert, settings.showDetails);
    const text = content.body ? `${content.title}\n${content.body}` : content.title;
    const sent = yield* Effect.result(this.#options.imessage.send(recipient, text));
    if (sent._tag === "Failure") {
      logger.warn("An iMessage alert could not be sent.", toLogValue(sent.failure.cause));
      return delivery("imessage", "failed", 0, sourceText("error.connector.phoneAlertMessagesFailed"));
    }
    return delivery("imessage", "sent", 1, null);
  });
}
