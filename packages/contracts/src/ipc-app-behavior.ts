export const QUIT_GUARDS = ["working", "always", "never"] as const;
export type QuitGuard = (typeof QUIT_GUARDS)[number];
export const DEFAULT_QUIT_GUARD: QuitGuard = "working";

export type RoutineWakeStatus =
  | { state: "no-routine" }
  | { state: "on-battery"; runAt: string }
  | { state: "ready"; runAt: string }
  | { state: "needs-command"; runAt: string; command: string };

export const PAGE_BUSY_GLOBAL = "marionPageBusy";
export const BACKGROUND_SERVICE_STATES = ["off", "on", "needs-approval", "unavailable"] as const;
export type BackgroundServiceState = (typeof BACKGROUND_SERVICE_STATES)[number];

export interface AppBehaviorPreference {
  launchAtLogin: boolean | null;
  backgroundService: BackgroundServiceState | null;
  keepRunningInBackground: boolean | null;
  keepAwake: boolean | null;
  keepAwakeOnBattery: boolean | null;
  wakeForRoutines: boolean | null;
  routineWakeStatus: RoutineWakeStatus | null;
  quitGuard: QuitGuard | null;
}

export interface AppBehaviorPreferenceChange {
  launchAtLogin?: boolean;
  backgroundService?: boolean;
  keepRunningInBackground?: boolean;
  keepAwake?: boolean;
  keepAwakeOnBattery?: boolean;
  wakeForRoutines?: boolean;
  quitGuard?: QuitGuard;
}
