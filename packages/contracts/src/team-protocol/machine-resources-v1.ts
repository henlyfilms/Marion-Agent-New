export const MACHINE_RESOURCES_CAPABILITY = "machine-resources-v1";

export const MACHINE_METRICS = ["disk", "memory", "cpu"] as const;
export type MachineMetric = (typeof MACHINE_METRICS)[number];

export const MACHINE_ALERT_LEVEL_MIN = 50;
export const MACHINE_ALERT_LEVEL_MAX = 99;

export const MACHINE_ALERT_EVENT = "machine-alert";

export interface MachineAlertEvent {
  type: typeof MACHINE_ALERT_EVENT;
  alertId: string;
  metric: MachineMetric;
  percent: number;
  level: number;
}
