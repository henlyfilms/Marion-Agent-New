import type { AgentEvent } from "@marion/contracts/ipc";

export interface KeepAwakeOptions {
  enabled: () => boolean;
  agentsWorking: () => boolean;
  onBatteryToo: () => boolean;
  onBattery: () => boolean;
  start: () => number;
  stop: (id: number) => void;
  log: (message: string) => void;
}

export class KeepAwake {
  readonly #options: KeepAwakeOptions;
  #blocker: number | null = null;

  constructor(options: KeepAwakeOptions) {
    this.#options = options;
  }

  sync(): void {
    const wanted = this.#options.agentsWorking() || this.#options.enabled();
    const hold = wanted && (this.#options.onBatteryToo() || !this.#options.onBattery());
    if (hold && this.#blocker === null) {
      this.#blocker = this.#options.start();
      this.#options.log("Keeping this computer awake.");
    } else if (!hold && this.#blocker !== null) {
      this.dispose();
      this.#options.log("Letting this computer sleep.");
    }
  }

  dispose(): void {
    if (this.#blocker !== null) this.#options.stop(this.#blocker);
    this.#blocker = null;
  }
}

export interface AgentWorkWatchOptions {
  working: () => boolean;
  changed: () => void;
  checkMs: number;
  runtimeCheckMs: number;
}

const WORK_EVENTS: ReadonlySet<AgentEvent["type"]> = new Set(["turn-started", "turn-completed", "missions-changed"]);

export class AgentWorkWatch {
  readonly #options: AgentWorkWatchOptions;
  #working = false;
  #checks: ReturnType<typeof setInterval> | null = null;
  #runtimeCheck: ReturnType<typeof setTimeout> | null = null;

  constructor(options: AgentWorkWatchOptions) {
    this.#options = options;
  }

  get working(): boolean {
    return this.#working;
  }

  start(): void {
    this.#checks = setInterval(() => this.refresh(), this.#options.checkMs);
    this.#checks.unref?.();
  }

  observe(type: AgentEvent["type"]): void {
    if (WORK_EVENTS.has(type)) this.refresh();
    else if (type === "runtime-snapshot" && this.#runtimeCheck === null) {
      this.#runtimeCheck = setTimeout(() => {
        this.#runtimeCheck = null;
        this.refresh();
      }, this.#options.runtimeCheckMs);
      this.#runtimeCheck.unref?.();
    }
  }

  refresh(): void {
    const working = this.#options.working();
    if (working === this.#working) return;
    this.#working = working;
    this.#options.changed();
  }

  dispose(): void {
    if (this.#checks !== null) clearInterval(this.#checks);
    if (this.#runtimeCheck !== null) clearTimeout(this.#runtimeCheck);
    this.#checks = null;
    this.#runtimeCheck = null;
  }
}
