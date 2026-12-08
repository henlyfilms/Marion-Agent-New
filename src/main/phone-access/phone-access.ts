import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { PhoneAccessStatus, PhoneAccessTailscaleState } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { Effect, Result, Schema } from "effect";
import { PreferenceStore } from "../preference-file";
import type { VoiceApiKeyStore } from "../voice-api-key-store";
import type { PhoneServer } from "./phone-server";
import type { TailscaleAdapter } from "./tailscale-adapter";

export const PHONE_ACCESS_SETTINGS_FILE = "phone-access-settings-v1.json";
export const PHONE_ACCESS_TOKEN_FILE = "phone-access-token.json";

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
  localPort: number;
  httpsPort: number;
  changed: (status: PhoneAccessStatus) => void;
}

export class PhoneAccess {
  readonly #options: PhoneAccessOptions;

  constructor(options: PhoneAccessOptions) {
    this.#options = options;
  }

  sessionMatches(cookieValue: string): boolean {
    const token = this.#options.token.get();
    return token !== null && this.#options.preference.get().enabled && equalText(cookieValue, phoneSessionValue(token));
  }

  pair(code: string): string | null {
    const token = this.#options.token.get();
    if (token === null || !this.#options.preference.get().enabled || !equalText(code, token)) return null;
    return phoneSessionValue(token);
  }

  readonly start = Effect.fn("PhoneAccess.start")(function* (this: PhoneAccess) {
    if (!this.#options.preference.get().enabled) return;
    if (this.#options.token.get() === null) yield* Effect.ignore(this.#newToken());
    const started = yield* Effect.result(this.#listen());
    if (Result.isFailure(started)) return;
    yield* Effect.ignore(this.#link());
    yield* Effect.ignore(this.#publish());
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
      pairingUrl: url !== null && token !== null && enabled ? `${url}pair?code=${encodeURIComponent(token)}` : null,
      connectedDevices: this.#options.server.clientCount,
    };
    return status;
  });

  readonly setEnabled = Effect.fn("PhoneAccess.setEnabled")(function* (this: PhoneAccess, enabled: boolean) {
    if (enabled) {
      if (this.#options.token.get() === null) yield* this.#newToken();
      yield* this.#options.preference
        .update(() => ({ enabled: true }))
        .pipe(Effect.mapError(() => refused("error.connector.phoneAccessFailed")));
      yield* this.#listen();
      yield* Effect.ignore(this.#link());
    } else {
      yield* this.#options.preference
        .update(() => ({ enabled: false }))
        .pipe(Effect.mapError(() => refused("error.connector.phoneAccessFailed")));
      yield* Effect.ignore(this.#options.tailscale.unserve(this.#options.httpsPort));
      yield* Effect.promise(() => this.#options.server.stop());
    }
    return yield* this.#publish();
  });

  readonly linkTailscale = Effect.fn("PhoneAccess.linkTailscale")(function* (this: PhoneAccess) {
    if (!this.#options.preference.get().enabled) return yield* refused("error.connector.phoneAccessFailed");
    yield* this.#listen();
    yield* this.#link();
    return yield* this.#publish();
  });

  readonly resetPairing = Effect.fn("PhoneAccess.resetPairing")(function* (this: PhoneAccess) {
    yield* this.#newToken();
    this.#options.server.disconnectAll();
    return yield* this.#publish();
  });

  readonly clientsChanged = Effect.fn("PhoneAccess.clientsChanged")(function* (this: PhoneAccess) {
    yield* this.#publish();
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
