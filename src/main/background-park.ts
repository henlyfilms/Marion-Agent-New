export const BACKGROUND_PARK_DELAY_MS = 5 * 60 * 1_000;
export const BACKGROUND_PARK_RETRY_MS = 30 * 1_000;
export const BACKGROUND_PARK_DELAY_ENV = "MARION_DEV_BACKGROUND_PARK_MS";

export interface BackgroundParkHost {
  runsInBackground: () => boolean;
  visibleWindows: () => number;
  enterBackground: () => void;
  pageBusy: () => Promise<readonly string[]>;
  park: () => Promise<void>;
  log: (message: string) => void;
}

export type BackgroundParkTimer = (run: () => void, ms: number) => () => void;

const systemTimer: BackgroundParkTimer = (run, ms) => {
  const handle = setTimeout(run, ms);
  handle.unref?.();
  return () => clearTimeout(handle);
};

export function backgroundParkDelay(environment: NodeJS.ProcessEnv, isPackaged: boolean): number {
  const value = Number(environment[BACKGROUND_PARK_DELAY_ENV]);
  return !isPackaged && Number.isFinite(value) && value > 0 ? value : BACKGROUND_PARK_DELAY_MS;
}

export class BackgroundPark {
  readonly #host: BackgroundParkHost;
  readonly #delayMs: number;
  readonly #retryMs: number;
  readonly #setTimer: BackgroundParkTimer;
  #timer: (() => void) | null = null;
  #generation = 0;

  constructor(options: {
    host: BackgroundParkHost;
    delayMs?: number;
    retryMs?: number;
    timer?: BackgroundParkTimer;
  }) {
    this.#host = options.host;
    this.#delayMs = options.delayMs ?? BACKGROUND_PARK_DELAY_MS;
    this.#retryMs = options.retryMs ?? BACKGROUND_PARK_RETRY_MS;
    this.#setTimer = options.timer ?? systemTimer;
  }

  get waiting(): boolean {
    return this.#timer !== null;
  }

  windowHidden(): void {
    if (!this.#host.runsInBackground() || this.#host.visibleWindows() > 0) return;
    this.#host.enterBackground();
    if (this.#timer !== null) return;
    this.#host.log(`The window page stays loaded for ${Math.round(this.#delayMs / 1_000)} s after the close.`);
    this.#schedule(this.#delayMs);
  }

  windowShown(): void {
    this.cancel();
  }

  cancel(): void {
    this.#generation += 1;
    if (this.#timer === null) return;
    const clear = this.#timer;
    this.#timer = null;
    clear();
  }

  #schedule(ms: number): void {
    const generation = this.#generation;
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      void this.#tryPark(generation);
    }, ms);
  }

  async #tryPark(generation: number): Promise<void> {
    if (generation !== this.#generation) return;
    if (!this.#host.runsInBackground() || this.#host.visibleWindows() > 0) return;
    const busy = await this.#host.pageBusy();
    if (generation !== this.#generation) return;
    if (busy.length > 0) {
      this.#host.log(`The window page stays loaded because it is busy: ${busy.join(", ")}.`);
      this.#schedule(this.#retryMs);
      return;
    }
    await this.#host.park();
  }
}
