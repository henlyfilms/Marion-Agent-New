import { Effect, Semaphore } from "effect";
import {
  readAnalyticsPreference,
  readSavedAnalyticsPreference,
  saveAnalyticsDefault,
  writeAnalyticsPreference,
} from "./analytics-preference-store";

export interface AnalyticsPreferenceServiceOptions {
  path: string;
  setTrackingEnabled: (enabled: boolean) => void;
}

export class AnalyticsPreferenceService {
  readonly #writes = Semaphore.makeUnsafe(1);
  readonly #path: string;
  readonly #setTrackingEnabled: (enabled: boolean) => void;

  constructor(options: AnalyticsPreferenceServiceOptions) {
    this.#path = options.path;
    this.#setTrackingEnabled = options.setTrackingEnabled;
  }

  read(setupCompleted: boolean) {
    return this.#writes.withPermit(readAnalyticsPreference(this.#path, setupCompleted));
  }

  saveDefault(setupCompleted: boolean) {
    return this.#writes.withPermit(saveAnalyticsDefault(this.#path, setupCompleted));
  }

  readonly set = Effect.fn("AnalyticsPreferences.set")(function* (
    this: AnalyticsPreferenceService,
    enabled: boolean,
    chosen: boolean,
  ) {
    const preference = yield* this.#writes.withPermit(
      readSavedAnalyticsPreference(this.#path).pipe(
        Effect.map((saved) => saved?.keepOff ?? false),
        Effect.orElseSucceed(() => true),
        Effect.flatMap((keepOff) => writeAnalyticsPreference(this.#path, enabled, keepOff, chosen ? Date.now() : null)),
        Effect.tap((saved) => Effect.sync(() => this.#setTrackingEnabled(saved.enabled))),
        Effect.uninterruptible,
      ),
    );
    return preference;
  }).bind(this);
}
