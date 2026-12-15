import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect, Result, Semaphore } from "effect";
import { isMissingFileError } from "../../backend/file-errors";
import { type PreferenceFileFailure, readPreferenceFile, writePreferenceFile } from "../preference-file";
import type { WebPushTarget } from "./web-push";

export const PHONE_PUSH_SUBSCRIPTIONS_FILE = "phone-push-subscriptions-v1.json";

const SUBSCRIPTION_LIMIT = 10;
const KEY_PATTERN = /^[A-Za-z0-9_-]+$/u;

export interface StoredPushSubscription extends WebPushTarget {
  createdAt: number;
}

export function pushEndpointAllowed(endpoint: string, hostAllowed: (url: URL) => boolean): boolean {
  if (endpoint.length > 2048) return false;
  try {
    const url = new URL(endpoint);
    return !url.username && !url.password && hostAllowed(url);
  } catch {
    return false;
  }
}

export function pushKeysValid(p256dh: string, auth: string): boolean {
  if (!KEY_PATTERN.test(p256dh) || !KEY_PATTERN.test(auth)) return false;
  return Buffer.from(p256dh, "base64url").length === 65 && Buffer.from(auth, "base64url").length === 16;
}

const APPLE_PUSH_HOST = /^(?:[a-z0-9-]+\.)*push\.apple\.com$/u;
const OTHER_PUSH_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);

export function knownPushServiceHost(url: URL): boolean {
  if (url.protocol !== "https:" || url.port !== "") return false;
  return (
    APPLE_PUSH_HOST.test(url.hostname) ||
    OTHER_PUSH_HOSTS.has(url.hostname) ||
    url.hostname.endsWith(".notify.windows.com")
  );
}

function decodeSubscription(value: unknown): StoredPushSubscription | null {
  if (!isDynamicRecord(value)) return null;
  const { endpoint, p256dh, auth, createdAt } = value;
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (!pushKeysValid(p256dh, auth)) return null;
  return { endpoint, p256dh, auth, createdAt: typeof createdAt === "number" ? createdAt : 0 };
}

function decodeFile(parsed: unknown): StoredPushSubscription[] {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.subscriptions)) return [];
  return parsed.subscriptions.flatMap((entry) => {
    const decoded = decodeSubscription(entry);
    return decoded ? [decoded] : [];
  });
}

export class PushSubscriptionStore {
  readonly #path: string;
  readonly #writes = Semaphore.makeUnsafe(1);
  #subscriptions: StoredPushSubscription[] = [];

  constructor(path: string) {
    this.#path = path;
  }

  get count(): number {
    return this.#subscriptions.length;
  }

  list(): StoredPushSubscription[] {
    return this.#subscriptions.map((subscription) => ({ ...subscription }));
  }

  readonly load = Effect.fn("PushSubscriptionStore.load")(function* (this: PushSubscriptionStore) {
    const loaded = yield* Effect.result(readPreferenceFile(this.#path, decodeFile));
    if (Result.isSuccess(loaded)) {
      this.#subscriptions = loaded.success;
      return;
    }
    if (isMissingFileError(loaded.failure.cause) || loaded.failure.cause instanceof SyntaxError) return;
    return yield* loaded.failure;
  });

  readonly add = Effect.fn("PushSubscriptionStore.add")(function* (
    this: PushSubscriptionStore,
    subscription: WebPushTarget,
    now: number,
  ) {
    yield* this.#change((current) =>
      [
        { ...subscription, createdAt: now },
        ...current.filter((entry) => entry.endpoint !== subscription.endpoint),
      ].slice(0, SUBSCRIPTION_LIMIT),
    );
  });

  readonly remove = Effect.fn("PushSubscriptionStore.remove")(function* (
    this: PushSubscriptionStore,
    endpoints: readonly string[],
  ) {
    if (!this.#subscriptions.some((entry) => endpoints.includes(entry.endpoint))) return;
    yield* this.#change((current) => current.filter((entry) => !endpoints.includes(entry.endpoint)));
  });

  readonly clear = Effect.fn("PushSubscriptionStore.clear")(function* (this: PushSubscriptionStore) {
    yield* this.#change(() => []);
  });

  #change(
    update: (current: StoredPushSubscription[]) => StoredPushSubscription[],
  ): Effect.Effect<void, PreferenceFileFailure> {
    return this.#writes.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          const next = update(this.list());
          return writePreferenceFile(this.#path, { version: 1, subscriptions: next }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                this.#subscriptions = next;
              }),
            ),
          );
        }),
      ),
    );
  }
}
