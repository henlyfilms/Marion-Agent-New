import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  PhoneAccessStatus,
  PhoneAccessTailscaleState,
  PhonePushSubscriptionInput,
  UrgentAlert,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result, Schema } from "effect";
import { PreferenceStore } from "../preference-file";
import type { VoiceApiKeyStore } from "../voice-api-key-store";
import type { PhoneAlerts } from "./phone-alerts";
import type { PhoneServer } from "./phone-server";
import type { TailscaleAdapter } from "./tailscale-adapter";

export const PHONE_ACCESS_SETTINGS_FILE = "phone-access-settings-v1.json";
export const PHONE_ACCESS_TOKEN_FILE = "phone-access-token.json";

const logger = createMarionLogger("phone-access");

const PAIRING_CODE_LIFETIME_MS = 10 * 60_000;

interface PhoneAccessPreference {
  enabled: boolean;
}

class PhoneAccessFailed extends Schema.TaggedError<PhoneAccessFailed>()("PhoneAccessFailed", {
  cause: Schema.Defect(),
}) {}

type PhoneAccessTextKey =
  | "error.connector.phoneAccessFailed"
  | "error.connector.phoneAccessPortBusy"
  | "error.connector.phoneTailscaleMissing"
  | "error.connector.phoneTailscaleOffline"
  | "error.connector.phoneTailscaleLinkFailed";

function refused(key: PhoneAccessTextKey): PhoneAccessFailed {
  return new PhoneAccessFailed({ cause: new Error(sourceText(key)) });
}

function decodePhoneAccessPreference(parsed: unknown): PhoneAccessPreference | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  return { enabled: parsed.enabled === true };
}

export function phoneAccessPreferenceStore(
  path: string,
  enabledByDefault: boolean,
): PreferenceStore<PhoneAccessPreference> {
  return new PreferenceStore({
    path,
    defaultValue: { enabled: enabledByDefault },
    decode: decodePhoneAccessPreference,
  });
}

function phoneSessionValue(token: string): string {
  return createHash("sha256").update(`marion-phone-session:${token}`).digest("base64url");
}

function equalText(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface PhoneAccessOptions {
  preference: PreferenceStore<PhoneAccessPreference>;
  token: VoiceApiKeyStore;
  tailscale: TailscaleAdapter;
  server: PhoneServer;
  alerts: PhoneAlerts;
  now: () => number;
  localPort: number;
  httpsPort: number;
  changed: (status: PhoneAccessStatus) => void;
}

function logFailure(message: string) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.tapError((error) => Effect.sync(() => logger.warn(message, toLogValue(error)))));
}

export class PhoneAccess {
  readonly #options: PhoneAccessOptions;
  #pairingCode: { code: string; expiresAt: number } | null = null;

  constructor(options: PhoneAccessOptions) {
    this.#options = options;
  }

  get alerts(): PhoneAlerts {
    return this.#options.alerts;
  }

  sessionMatches(cookieValue: string): boolean {
    const token = this.#options.token.get();
    return token !== null && this.#options.preference.get().enabled && equalText(cookieValue, phoneSessionValue(token));
  }

  pair(code: string): string | null {
    const token = this.#options.token.get();
    const pairing = this.#pairingCode;
    if (token === null || !this.#options.preference.get().enabled || pairing === null) return null;
    if (pairing.expiresAt <= this.#options.now() || !equalText(code, pairing.code)) return null;
    this.#pairingCode = null;
    void Effect.runPromise(this.#publish().pipe(logFailure("The phone access status could not be shared.")));
    return phoneSessionValue(token);
  }

  #currentPairingCode(): string {
    const now = this.#options.now();
    if (this.#pairingCode === null || this.#pairingCode.expiresAt - now < PAIRING_CODE_LIFETIME_MS / 2)
      this.#pairingCode = { code: randomBytes(18).toString("base64url"), expiresAt: now + PAIRING_CODE_LIFETIME_MS };
    return this.#pairingCode.code;
  }

  readonly start = Effect.fn("PhoneAccess.start")(function* (this: PhoneAccess) {
    if (!this.#options.preference.get().enabled) return;
    if (this.#options.token.get() === null)
      yield* Effect.ignore(this.#newToken().pipe(logFailure("The phone pairing key could not be made.")));
    const started = yield* Effect.result(this.#listen().pipe(logFailure("The phone server could not start.")));
    if (Result.isFailure(started)) return;
    yield* Effect.ignore(this.#link().pipe(logFailure("Tailscale could not share Marion Agent at start.")));
    yield* this.#publish();
  });

  readonly urgentAlert = Effect.fn("PhoneAccess.urgentAlert")(function* (this: PhoneAccess, alert: UrgentAlert) {
    return yield* this.#options.alerts.urgentAlert(alert);
  });

  readonly pushSubscribe = Effect.fn("PhoneAccess.pushSubscribe")(function* (
    this: PhoneAccess,
    input: PhonePushSubscriptionInput,
  ) {
    yield* this.#options.alerts.subscribe(input);
    return yield* this.#publish();
  });

  readonly pushUnsubscribe = Effect.fn("PhoneAccess.pushUnsubscribe")(function* (this: PhoneAccess, endpoint: string) {
    yield* this.#options.alerts.unsubscribe(endpoint);
    return yield* this.#publish();
  });

  readonly status = Effect.fn("PhoneAccess.status")(function* (this: PhoneAccess) {
    const enabled = this.#options.preference.get().enabled;
    const port = this.#options.server.port;
    const node = yield* this.#options.tailscale.node();
    let tailscale: PhoneAccessTailscaleState = "not-installed";
    let url: string | null = null;
    if (node.kind === "offline") tailscale = "not-connected";
    if (node.kind === "online") {
      tailscale = "not-linked";
      if (port !== null) {
        const target = yield* this.#options.tailscale.servedTarget(node.dnsName, this.#options.httpsPort);
        if (target === localTarget(port)) {
          tailscale = "linked";
          url = `https://${node.dnsName}:${this.#options.httpsPort}/`;
        }
      }
    }
    const token = this.#options.token.get();
    const status: PhoneAccessStatus = {
      enabled,
      serving: port !== null,
      tailscale,
      url,
      pairingUrl: url !== null && token !== null && enabled ? `${url}pair#code=${this.#currentPairingCode()}` : null,
      connectedDevices: this.#options.server.clientCount,
      pushDevices: this.#options.alerts.pushDevices,
    };
    return status;
  });

  readonly setEnabled = Effect.fn("PhoneAccess.setEnabled")(function* (this: PhoneAccess, enabled: boolean) {
    if (enabled) {
      if (this.#options.token.get() === null) yield* this.#newToken();
      yield* this.#options.preference
        .update(() => ({ enabled: true }))
        .pipe(Effect.mapError(() => refused("error.connector.phoneAccessFailed")));
      yield* this.#listen().pipe(logFailure("The phone server could not start."));
      yield* Effect.ignore(this.#link().pipe(logFailure("Tailscale could not share Marion Agent.")));
    } else {
      yield* this.#options.preference
        .update(() => ({ enabled: false }))
        .pipe(Effect.mapError(() => refused("error.connector.phoneAccessFailed")));
      yield* Effect.ignore(
        this.#options.tailscale
          .unserve(this.#options.httpsPort)
          .pipe(logFailure("Tailscale could not stop sharing Marion Agent.")),
      );
      yield* Effect.promise(() => this.#options.server.stop());
    }
    return yield* this.#publish();
  });

  readonly linkTailscale = Effect.fn("PhoneAccess.linkTailscale")(function* (this: PhoneAccess) {
    if (!this.#options.preference.get().enabled) return yield* refused("error.connector.phoneAccessFailed");
    yield* this.#listen().pipe(logFailure("The phone server could not start."));
    yield* this.#link().pipe(logFailure("Tailscale could not share Marion Agent."));
    return yield* this.#publish();
  });

  readonly resetPairing = Effect.fn("PhoneAccess.resetPairing")(function* (this: PhoneAccess) {
    yield* this.#newToken();
    this.#pairingCode = null;
    this.#options.server.disconnectAll();
    yield* this.#options.alerts.forgetDevices().pipe(logFailure("Push devices could not be removed."));
    return yield* this.#publish();
  });

  readonly clientsChanged = Effect.fn("PhoneAccess.clientsChanged")(function* (this: PhoneAccess) {
    yield* this.#publish().pipe(logFailure("The phone access status could not be shared."));
  });

  readonly dispose = Effect.fn("PhoneAccess.dispose")(function* (this: PhoneAccess) {
    yield* Effect.promise(() => this.#options.server.stop());
  });

  readonly #publish = Effect.fn("PhoneAccess.publish")(function* (this: PhoneAccess) {
    const status = yield* this.status();
    this.#options.changed(status);
    return status;
  });

  readonly #newToken = Effect.fn("PhoneAccess.newToken")(function* (this: PhoneAccess) {
    yield* this.#options.token
      .set(randomBytes(32).toString("base64url"))
      .pipe(Effect.mapError(() => refused("error.connector.phoneAccessFailed")));
  });

  readonly #listen = Effect.fn("PhoneAccess.listen")(function* (this: PhoneAccess) {
    yield* Effect.tryPromise({
      try: () => this.#options.server.start(this.#options.localPort),
      catch: (cause) =>
        isDynamicRecord(cause) && cause.code === "EADDRINUSE"
          ? refused("error.connector.phoneAccessPortBusy")
          : new PhoneAccessFailed({ cause }),
    });
  });

  readonly #link = Effect.fn("PhoneAccess.link")(function* (this: PhoneAccess) {
    const port = this.#options.server.port;
    if (port === null) return yield* refused("error.connector.phoneAccessFailed");
    const node = yield* this.#options.tailscale.node();
    if (node.kind === "missing") return yield* refused("error.connector.phoneTailscaleMissing");
    if (node.kind === "offline") return yield* refused("error.connector.phoneTailscaleOffline");
    const target = localTarget(port);
    if ((yield* this.#options.tailscale.servedTarget(node.dnsName, this.#options.httpsPort)) === target) return;
    yield* this.#options.tailscale
      .serve(this.#options.httpsPort, target)
      .pipe(Effect.mapError(() => refused("error.connector.phoneTailscaleLinkFailed")));
  });
}

function localTarget(port: number): string {
  return `http://127.0.0.1:${port}`;
}
