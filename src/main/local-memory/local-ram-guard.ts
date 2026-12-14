import {
  type LocalMemorySnapshot,
  type LocalModelMemory,
  type MemoryPressureLevel,
  ramCeilingPaused,
  usedMemoryPercent,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { Deferred, Effect } from "effect";
import type { HostMemory, HostMemoryLevel } from "../../backend/host-memory";

const LOCAL_RAM_SAMPLE_MS = 5_000;

interface LocalRamReadings {
  memory: () => Effect.Effect<{ totalBytes: number; availableBytes: number } | null>;
  pressure: () => Effect.Effect<MemoryPressureLevel | null>;
  models: () => Effect.Effect<LocalModelMemory[] | null>;
}

export interface LocalRamGuardOptions {
  readings: LocalRamReadings;
  settings: () => WorkloadSettings;
  onError: (message: string, error: unknown) => void;
  sampleMs?: number;
  now?: () => number;
}

export class LocalRamGuard implements HostMemory {
  readonly hostedPlan = false;
  readonly quietHolds = true;
  readonly #options: LocalRamGuardOptions;
  readonly #listeners = new Set<() => void>();
  readonly #snapshotListeners = new Set<(snapshot: LocalMemorySnapshot) => void>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #pending: Deferred.Deferred<LocalMemorySnapshot> | null = null;
  #snapshot: LocalMemorySnapshot;
  #overridden = false;

  constructor(options: LocalRamGuardOptions) {
    this.#options = options;
    const settings = options.settings();
    this.#snapshot = {
      totalBytes: null,
      availableBytes: null,
      usedBytes: null,
      usedPercent: null,
      pressure: null,
      modelServer: "absent",
      models: [],
      paused: false,
      pausedSince: null,
      ceilingPercent: settings.ramCeilingPercent,
      resumePercent: settings.ramResumePercent,
      checkedAt: new Date(this.#now()).toISOString(),
    };
  }

  start(): void {
    if (this.#timer) return;
    void Effect.runPromise(this.tick());
    this.#timer = setInterval(() => void Effect.runPromise(this.tick()), this.#options.sampleMs ?? LOCAL_RAM_SAMPLE_MS);
    this.#timer.unref();
  }

  stop(): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (this.#timer) clearInterval(this.#timer);
      this.#timer = null;
      this.#snapshotListeners.clear();
      return this.#pending ? Effect.asVoid(Deferred.await(this.#pending)) : Effect.void;
    });
  }

  level(): HostMemoryLevel {
    return this.#snapshot.paused ? "low" : "ok";
  }

  turnLimit(): null {
    return null;
  }

  reserveTurn(): () => void {
    return () => {};
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onSnapshot(listener: (snapshot: LocalMemorySnapshot) => void): () => void {
    this.#snapshotListeners.add(listener);
    return () => this.#snapshotListeners.delete(listener);
  }

  snapshot(): LocalMemorySnapshot {
    return { ...this.#snapshot, models: [...this.#snapshot.models] };
  }

  runDespiteHighMemory(): Effect.Effect<LocalMemorySnapshot> {
    return Effect.suspend(() => {
      this.#overridden = true;
      return this.tick();
    });
  }

  tick(): Effect.Effect<LocalMemorySnapshot> {
    return Effect.suspend(() => {
      if (this.#pending) return Deferred.await(this.#pending);
      const pending = Deferred.makeUnsafe<LocalMemorySnapshot>();
      this.#pending = pending;
      return this.#sample().pipe(
        Effect.onExit((exit) =>
          Effect.gen({ self: this }, function* () {
            this.#pending = null;
            yield* Deferred.done(pending, exit);
          }),
        ),
      );
    }).pipe(Effect.uninterruptible);
  }

  #sample = Effect.fn("LocalRamGuard.sample")(function* (this: LocalRamGuard) {
    const { readings } = this.#options;
    const [memory, pressure, models] = yield* Effect.all([readings.memory(), readings.pressure(), readings.models()], {
      concurrency: "unbounded",
    });
    const settings = this.#options.settings();
    const totalBytes = memory?.totalBytes ?? null;
    const availableBytes = memory?.availableBytes ?? null;
    const usedPercent = usedMemoryPercent(totalBytes, availableBytes);
    const wasPaused = this.#snapshot.paused || this.#overridden;
    const held = ramCeilingPaused(
      wasPaused,
      { usedPercent, pressure, localModelsLoaded: (models?.length ?? 0) > 0 },
      settings,
    );
    if (!held) this.#overridden = false;
    const paused = held && !this.#overridden;
    const checkedAt = new Date(this.#now()).toISOString();
    this.#snapshot = {
      totalBytes,
      availableBytes,
      usedBytes: totalBytes === null || availableBytes === null ? null : Math.max(0, totalBytes - availableBytes),
      usedPercent,
      pressure,
      modelServer: models === null ? "absent" : "running",
      models: models ?? [],
      paused,
      pausedSince: paused ? (wasPaused ? this.#snapshot.pausedSince : checkedAt) : null,
      ceilingPercent: settings.ramCeilingPercent,
      resumePercent: settings.ramResumePercent,
      checkedAt,
    };
    const snapshot = this.snapshot();
    for (const listener of this.#listeners) this.#notify(() => listener());
    for (const listener of this.#snapshotListeners) this.#notify(() => listener(snapshot));
    return snapshot;
  });

  #notify(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.#options.onError("A memory listener failed.", error);
    }
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }
}
