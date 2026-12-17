const MAX_TIMER_MS = 60_000;

export interface SleepSafeClock {
  now(): number;
  schedule(at: number, run: () => void): () => void;
}

export interface WakeClockTime {
  now(): number;
  delay(ms: number, run: () => void): () => void;
}

const systemTime: WakeClockTime = {
  now: () => Date.now(),
  delay: (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

interface Alarm {
  readonly at: number;
  readonly run: () => void;
  cancelDelay: (() => void) | null;
}

export class WakeClock implements SleepSafeClock {
  readonly #time: WakeClockTime;
  readonly #alarms = new Set<Alarm>();
  #suspended = false;

  constructor(time: WakeClockTime = systemTime) {
    this.#time = time;
  }

  now(): number {
    return this.#time.now();
  }

  schedule(at: number, run: () => void): () => void {
    const alarm: Alarm = { at, run, cancelDelay: null };
    this.#alarms.add(alarm);
    this.#arm(alarm);
    return () => {
      this.#disarm(alarm);
      this.#alarms.delete(alarm);
    };
  }

  suspend(): void {
    this.#suspended = true;
    for (const alarm of this.#alarms) this.#disarm(alarm);
  }

  resume(): void {
    this.#suspended = false;
    for (const alarm of this.#alarms) this.#arm(alarm);
  }

  #arm(alarm: Alarm): void {
    this.#disarm(alarm);
    if (this.#suspended) return;
    const wait = Math.max(0, Math.min(alarm.at - this.#time.now(), MAX_TIMER_MS));
    alarm.cancelDelay = this.#time.delay(wait, () => {
      alarm.cancelDelay = null;
      if (!this.#alarms.has(alarm)) return;
      if (this.#time.now() < alarm.at) {
        this.#arm(alarm);
        return;
      }
      this.#alarms.delete(alarm);
      alarm.run();
    });
  }

  #disarm(alarm: Alarm): void {
    alarm.cancelDelay?.();
    alarm.cancelDelay = null;
  }
}
