export const HOST_UPDATE_CAPABILITY = "host-update-v1";

const HOST_RESTART_EVENT = "host-restart";

const HOST_RESTART_STATES = ["none", "waiting", "restarting"] as const;

export type HostRestartState = (typeof HOST_RESTART_STATES)[number];

export interface HostRestartEvent {
  type: typeof HOST_RESTART_EVENT;
  state: HostRestartState;
  version: string | null;
}
