import {
  type AppBehaviorPreference,
  type AppBehaviorPreferenceChange,
  type BackgroundServiceState,
  DEFAULT_QUIT_GUARD,
  QUIT_GUARDS,
  type QuitGuard,
  type RoutineWakeStatus,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isOneOf } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result, Semaphore } from "effect";
import { isMissingFileError } from "../backend/file-errors";
import type {
  BackgroundServiceFailure,
  BackgroundServiceRegistrar,
  BackgroundServiceStatus,
} from "./background-service";
import type { LoginItem, LoginItemFailure } from "./login-item";
import { type PreferenceFileFailure, readPreferenceFile, writePreferenceFile } from "./preference-file";

const logger = createMarionLogger("app-behavior");

interface StoredAppBehavior {
  keepRunningInBackground: boolean;
  keepAwake: boolean;
  keepAwakeOnBattery: boolean;
  wakeForRoutines: boolean;
  quitGuard: QuitGuard;
  runInBackground: boolean;
}

export class AppBehaviorService {
  readonly #path: string;
  readonly #loginItem: LoginItem | null;
  readonly #offersBackground: boolean;
  readonly #menuBar: boolean;
  readonly #offersKeepAwake: boolean;
  readonly #offersQuitGuard: boolean;
  readonly #routineWakeStatus: (() => Effect.Effect<RoutineWakeStatus>) | null;
  readonly #backgroundService: BackgroundServiceRegistrar | null;
  #runInBackground = false;
  #keepRunningInBackground = false;
  #keepAwake = false;
  #keepAwakeOnBattery = false;
  #wakeForRoutines = false;
  #quitGuard: QuitGuard = DEFAULT_QUIT_GUARD;
  #writes = Semaphore.makeUnsafe(1);
  readonly #listeners = new Set<() => void>();

  constructor(input: {
    path: string;
    loginItem: LoginItem | null;
    offersBackground: boolean;
    menuBar: boolean;
    offersKeepAwake: boolean;
    offersQuitGuard: boolean;
    routineWakeStatus?: (() => Effect.Effect<RoutineWakeStatus>) | null;
    backgroundService?: BackgroundServiceRegistrar | null;
  }) {
    this.#path = input.path;
    this.#loginItem = input.loginItem;
    this.#offersBackground = input.offersBackground;
    this.#menuBar = input.menuBar;
    this.#keepRunningInBackground = input.menuBar;
    this.#offersKeepAwake = input.offersKeepAwake;
    this.#offersQuitGuard = input.offersQuitGuard;
    this.#routineWakeStatus = input.routineWakeStatus ?? null;
    this.#backgroundService = input.backgroundService ?? null;
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return Effect.gen({ self: this }, function* () {
      const loaded = yield* Effect.result(
        readPreferenceFile(this.#path, (parsed) =>
          isDynamicRecord(parsed) && parsed.version === 1
            ? {
                keepRunningInBackground: this.#menuBar
                  ? parsed.menuBar !== false
                  : parsed.keepRunningInBackground === true,
                keepAwake: parsed.keepAwake === true,
                keepAwakeOnBattery: parsed.keepAwakeOnBattery === true,
                wakeForRoutines: parsed.wakeForRoutines === true,
                quitGuard: isOneOf(QUIT_GUARDS, parsed.quitGuard) ? parsed.quitGuard : DEFAULT_QUIT_GUARD,
                runInBackground: parsed.runInBackground === true,
              }
            : null,
        ),
      );
      if (Result.isSuccess(loaded)) {
        if (loaded.success !== null) {
          this.#keepRunningInBackground = loaded.success.keepRunningInBackground;
          this.#keepAwake = loaded.success.keepAwake;
          this.#keepAwakeOnBattery = loaded.success.keepAwakeOnBattery;
          this.#wakeForRoutines = loaded.success.wakeForRoutines;
          this.#quitGuard = loaded.success.quitGuard;
          this.#runInBackground = loaded.success.runInBackground;
        }
      } else if (!isMissingFileError(loaded.failure.cause) && !(loaded.failure.cause instanceof SyntaxError))
        return yield* loaded.failure;
    });
  }

  get keepRunningInBackground(): boolean {
    return this.#offersBackground && this.#keepRunningInBackground;
  }

  get runsInBackground(): boolean {
    return this.#backgroundService !== null && this.#runInBackground;
  }

  get keepAwake(): boolean {
    return this.#offersKeepAwake && this.#keepAwake;
  }

  get keepAwakeOnBattery(): boolean {
    return this.#offersKeepAwake && this.#keepAwakeOnBattery;
  }

  get quitGuard(): QuitGuard {
    return this.#offersQuitGuard ? this.#quitGuard : DEFAULT_QUIT_GUARD;
  }

  readonly get = Effect.fn("AppBehavior.get")(function* (this: AppBehaviorService) {
    const launchAtLogin = yield* this.#readLoginItem();
    const preference: AppBehaviorPreference = {
      launchAtLogin: this.#backgroundService && launchAtLogin !== true ? null : launchAtLogin,
      backgroundService: yield* this.#backgroundServiceState(),
      keepRunningInBackground: this.#offersBackground ? this.#keepRunningInBackground : null,
      keepAwake: this.#offersKeepAwake ? this.#keepAwake : null,
      keepAwakeOnBattery: this.#offersKeepAwake ? this.#keepAwakeOnBattery : null,
      wakeForRoutines: this.#routineWakeStatus ? this.#wakeForRoutines : null,
      routineWakeStatus: this.#routineWakeStatus && this.#wakeForRoutines ? yield* this.#routineWakeStatus() : null,
      quitGuard: this.#offersQuitGuard ? this.#quitGuard : null,
    };
    return preference;
  });

  #readLoginItem(): Effect.Effect<boolean | null> {
    if (!this.#loginItem) return Effect.succeed(null);
    return this.#loginItem.read().pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          logger.warn("The login item could not be read.", toLogValue(error));
          return null;
        }),
      ),
    );
  }

  #backgroundServiceState(): Effect.Effect<BackgroundServiceState | null> {
    const registrar = this.#backgroundService;
    if (!registrar) return Effect.succeed(null);
    if (!this.#runInBackground) return Effect.succeed("off");
    return registrar.status().pipe(
      Effect.map(backgroundServiceState),
      Effect.catch((error) =>
        Effect.sync(() => {
          logger.warn("The background service state could not be read.", toLogValue(error));
          return "unavailable" as const;
        }),
      ),
    );
  }

  readonly set = Effect.fn("AppBehavior.set")(function* (
    this: AppBehaviorService,
    change: AppBehaviorPreferenceChange,
  ): Effect.fn.Return<AppBehaviorPreference, LoginItemFailure | PreferenceFileFailure | BackgroundServiceFailure> {
    const launchAtLogin = change.launchAtLogin;
    const loginItem = this.#loginItem;
    if (launchAtLogin !== undefined && loginItem)
      yield* this.#writes.withPermit(Effect.uninterruptible(loginItem.write(launchAtLogin)));
    const runInBackground = this.#backgroundService ? change.backgroundService : undefined;
    if (runInBackground !== undefined) {
      yield* this.#writes.withPermit(this.#applyBackgroundService(runInBackground));
      for (const listener of this.#listeners) listener();
    }
    const keepRunningInBackground = this.#offersBackground ? change.keepRunningInBackground : undefined;
    const keepAwake = this.#offersKeepAwake ? change.keepAwake : undefined;
    const keepAwakeOnBattery = this.#offersKeepAwake ? change.keepAwakeOnBattery : undefined;
    const wakeForRoutines = this.#routineWakeStatus ? change.wakeForRoutines : undefined;
    const quitGuard = this.#offersQuitGuard ? change.quitGuard : undefined;
    if (
      keepRunningInBackground !== undefined ||
      keepAwake !== undefined ||
      keepAwakeOnBattery !== undefined ||
      wakeForRoutines !== undefined ||
      quitGuard !== undefined
    ) {
      yield* this.#writes.withPermit(
        Effect.uninterruptible(
          Effect.suspend(() => {
            const next = {
              keepRunningInBackground: keepRunningInBackground ?? this.#keepRunningInBackground,
              keepAwake: keepAwake ?? this.#keepAwake,
              keepAwakeOnBattery: keepAwakeOnBattery ?? this.#keepAwakeOnBattery,
              wakeForRoutines: wakeForRoutines ?? this.#wakeForRoutines,
              quitGuard: quitGuard ?? this.#quitGuard,
            };
            return this.#writeFile({ ...next, runInBackground: this.#runInBackground }).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  this.#keepRunningInBackground = next.keepRunningInBackground;
                  this.#keepAwake = next.keepAwake;
                  this.#keepAwakeOnBattery = next.keepAwakeOnBattery;
                  this.#wakeForRoutines = next.wakeForRoutines;
                  this.#quitGuard = next.quitGuard;
                }),
              ),
            );
          }),
        ),
      );
      for (const listener of this.#listeners) listener();
    }
    return yield* this.get();
  });

  #applyBackgroundService(
    enabled: boolean,
  ): Effect.Effect<void, BackgroundServiceFailure | PreferenceFileFailure | LoginItemFailure> {
    const registrar = this.#backgroundService;
    if (!registrar) return Effect.void;
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        if (enabled) {
          yield* registrar.register();
          if (this.#loginItem && (yield* this.#loginItem.read())) yield* this.#loginItem.write(false);
        } else yield* registrar.unregister();
        yield* this.#writeFile({
          keepRunningInBackground: this.#keepRunningInBackground,
          keepAwake: this.#keepAwake,
          keepAwakeOnBattery: this.#keepAwakeOnBattery,
          wakeForRoutines: this.#wakeForRoutines,
          quitGuard: this.#quitGuard,
          runInBackground: enabled,
        });
        this.#runInBackground = enabled;
      }),
    );
  }

  #writeFile(next: StoredAppBehavior): Effect.Effect<void, PreferenceFileFailure> {
    const { keepRunningInBackground: running, ...others } = next;
    const file = this.#menuBar ? { menuBar: running, ...others } : { keepRunningInBackground: running, ...others };
    return writePreferenceFile(this.#path, { version: 1, ...file });
  }

  refreshBackgroundService(): Effect.Effect<void, BackgroundServiceFailure> {
    const registrar = this.#backgroundService;
    if (!registrar) return Effect.void;
    return this.#writes.withPermit(
      Effect.uninterruptible(
        Effect.gen({ self: this }, function* () {
          const status = yield* registrar.status();
          if (this.#runInBackground && (status === "not-registered" || status === "not-found")) {
            logger.info(`The background service is ${status}. Registering it again.`);
            yield* registrar.register();
          }
          if (!this.#runInBackground && (status === "enabled" || status === "requires-approval")) {
            logger.info("The background service is registered but the setting is off. Removing it.");
            yield* registrar.unregister();
          }
        }),
      ),
    );
  }

  refreshLoginItem(): Effect.Effect<void, LoginItemFailure> {
    return this.#loginItem ? this.#writes.withPermit(Effect.uninterruptible(this.#loginItem.refresh())) : Effect.void;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}

export function backgroundServiceState(status: BackgroundServiceStatus): BackgroundServiceState {
  if (status === "enabled") return "on";
  if (status === "requires-approval") return "needs-approval";
  return "unavailable";
}
