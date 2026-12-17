import {
  heldWork,
  holdsWorkload,
  type LocalMemorySnapshot,
  type LocalModelMemory,
  type MemoryPressureLevel,
  type MemoryWorkload,
  type PausedWork,
  usedMemoryPercent,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { Deferred, Effect } from "effect";
import { namesSameOllamaModel } from "../../backend/agent/local-model-load";
import type { HostMemory, HostMemoryLevel } from "../../backend/host-memory";

const LOCAL_RAM_SAMPLE_MS = 5_000;
const UNLOAD_COOLDOWN_MS = 60_000;

interface LocalRamReadings {
  memory: () => Effect.Effect<{ totalBytes: number; availableBytes: number } | null>;
  pressure: () => Effect.Effect<MemoryPressureLevel | null>;
  models: () => Effect.Effect<LocalModelMemory[] | null>;
}

export interface LocalModelUnloading {
  inUse: () => Effect.Effect<boolean>;
  unload: (model: string) => Effect.Effect<boolean>;
  cooldownMs?: number;
}

export interface LocalRamGuardOptions {
  readings: LocalRamReadings;
  settings: () => WorkloadSettings;
  unloading?: LocalModelUnloading;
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
  #held: PausedWork | null = null;
  #overridden: PausedWork | null = null;
  #expiries: ReadonlyMap<string, string | null> = new Map();
  readonly #unloadedAt = new Map<string, number>();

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
      pausedWork: null,
      workWaiting: false,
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

  level(workload: MemoryWorkload = "cloud", localModel: string | null = null): HostMemoryLevel {
    const { pausedWork, models } = this.#snapshot;
    if (!holdsWorkload(pausedWork, workload)) return "ok";
    const loaded = localModel !== null && models.some(({ name }) => namesSameOllamaModel(name, localModel));
    return pausedWork === "local" && loaded ? "ok" : "low";
  }

  noteWaiting(workload: MemoryWorkload): void {
    if (this.#snapshot.workWaiting || !holdsWorkload(this.#snapshot.pausedWork, workload)) return;
    this.#snapshot = { ...this.#snapshot, workWaiting: true };
    this.#publish();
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

  readonly runDespiteHighMemory = Effect.fn("LocalRamGuard.runDespiteHighMemory")(function* (this: LocalRamGuard) {
    if (this.#pending) yield* Deferred.await(this.#pending);
    this.#overridden = this.#held;
    return yield* this.tick();
  }).bind(this);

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

  readonly #sample = Effect.fn("LocalRamGuard.sample")(function* (this: LocalRamGuard) {
    yield* this.#read();
    if (this.#snapshot.pausedWork !== null && (yield* this.#unloadIdleModels())) yield* this.#read();
    this.#expiries = new Map(this.#snapshot.models.map((model) => [model.name, model.expiresAt]));
    for (const listener of this.#listeners) this.#notify(() => listener());
    this.#publish();
    return this.snapshot();
  });

  readonly #read = Effect.fn("LocalRamGuard.read")(function* (this: LocalRamGuard) {
    const { readings } = this.#options;
    const [memory, pressure, models] = yield* Effect.all([readings.memory(), readings.pressure(), readings.models()], {
      concurrency: "unbounded",
    });
    const settings = this.#options.settings();
    const totalBytes = memory?.totalBytes ?? null;
    const availableBytes = memory?.availableBytes ?? null;
    const usedPercent = usedMemoryPercent(totalBytes, availableBytes);
    this.#held = heldWork(
      this.#held,
      { usedPercent, pressure, localModelsLoaded: (models?.length ?? 0) > 0 },
      settings,
    );
    if (this.#held === null) this.#overridden = null;
    const released = this.#overridden === "all" || this.#overridden === this.#held;
    const pausedWork = released ? null : this.#held;
    const checkedAt = new Date(this.#now()).toISOString();
    this.#snapshot = {
      totalBytes,
      availableBytes,
      usedBytes: totalBytes === null || availableBytes === null ? null : Math.max(0, totalBytes - availableBytes),
      usedPercent,
      pressure,
      modelServer: models === null ? "absent" : "running",
      models: models ?? [],
      pausedWork,
      workWaiting: pausedWork !== null && this.#snapshot.workWaiting,
      pausedSince: pausedWork === null ? null : (this.#snapshot.pausedSince ?? checkedAt),
      ceilingPercent: settings.ramCeilingPercent,
      resumePercent: settings.ramResumePercent,
      checkedAt,
    };
  });

  readonly #unloadIdleModels = Effect.fn("LocalRamGuard.unloadIdleModels")(function* (this: LocalRamGuard) {
    const { unloading } = this.#options;
    const models = this.#snapshot.models;
    if (!unloading || models.length === 0) return false;
    const now = this.#now();
    const cooldownMs = unloading.cooldownMs ?? UNLOAD_COOLDOWN_MS;
    const idle = models.filter((model) => {
      const settled = this.#expiries.get(model.name) === model.expiresAt;
      const answering = model.expiresAt !== null && Date.parse(model.expiresAt) <= now;
      const attemptedAt = this.#unloadedAt.get(model.name);
      return settled && !answering && (attemptedAt === undefined || now - attemptedAt >= cooldownMs);
    });
    if (idle.length === 0 || (yield* unloading.inUse())) return false;
    const unloaded = yield* Effect.forEach(idle, (model) =>
      Effect.suspend(() => {
        this.#unloadedAt.set(model.name, now);
        return unloading.unload(model.name);
      }),
    );
    return unloaded.includes(true);
  });

  #publish(): void {
    const snapshot = this.snapshot();
    for (const listener of this.#snapshotListeners) this.#notify(() => listener(snapshot));
  }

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
