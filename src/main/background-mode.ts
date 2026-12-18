import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDynamicRecord, isNumber } from "@marion/contracts/runtime-values";

const BACKGROUND_RELAUNCH_FILE = "background-relaunch.json";
const BACKGROUND_RELAUNCH_LIMIT_MS = 15 * 60 * 1_000;

export interface BackgroundModeApp {
  setActivationPolicy: (policy: "regular" | "accessory") => void;
  showDock: () => Promise<void>;
  hideDock: () => void;
}

export class BackgroundMode {
  readonly #app: BackgroundModeApp;
  readonly #log: (message: string) => void;
  readonly #startedInBackground: boolean;
  #inBackground: boolean;

  constructor(options: { startedInBackground: boolean; app: BackgroundModeApp; log: (message: string) => void }) {
    this.#app = options.app;
    this.#log = options.log;
    this.#startedInBackground = options.startedInBackground;
    this.#inBackground = options.startedInBackground;
    if (this.#inBackground) {
      this.#app.setActivationPolicy("accessory");
      this.#app.hideDock();
      this.#log("Background mode: Marion Agent started with no window, no Dock icon and the accessory policy.");
    }
  }

  get startedInBackground(): boolean {
    return this.#startedInBackground;
  }

  get inBackground(): boolean {
    return this.#inBackground;
  }

  enterForeground(): Promise<void> {
    if (!this.#inBackground) return Promise.resolve();
    this.#inBackground = false;
    this.#app.setActivationPolicy("regular");
    this.#log("Background mode: the window opens. The Dock icon shows (regular policy).");
    return this.#app.showDock();
  }

  enterBackground(): void {
    if (this.#inBackground) return;
    this.#inBackground = true;
    this.#app.setActivationPolicy("accessory");
    this.#app.hideDock();
    this.#log("Background mode: the window closed. Marion Agent runs on with no Dock icon (accessory policy).");
  }
}

export function writeBackgroundRelaunch(userDataPath: string, now: number): void {
  writeFileSync(join(userDataPath, BACKGROUND_RELAUNCH_FILE), `${JSON.stringify({ version: 1, at: now })}\n`, {
    mode: 0o600,
  });
}

export function rememberUpdateRelaunch(userDataPath: string, inBackground: boolean, now: number): void {
  if (inBackground) writeBackgroundRelaunch(userDataPath, now);
  else rmSync(join(userDataPath, BACKGROUND_RELAUNCH_FILE), { force: true });
}

export function takeBackgroundRelaunch(userDataPath: string, now: number): boolean {
  const path = join(userDataPath, BACKGROUND_RELAUNCH_FILE);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
  rmSync(path, { force: true });
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isNumber(parsed.at)) return false;
  return parsed.at <= now && now - parsed.at <= BACKGROUND_RELAUNCH_LIMIT_MS;
}
