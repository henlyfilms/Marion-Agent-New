import type { MessagingPlatform } from "./ipc-messaging";

const ROUTINE_RESULT_DELIVERY_STATUSES = ["pending", "sending", "sent", "failed", "uncertain"] as const;
export type RoutineResultDeliveryStatus = (typeof ROUTINE_RESULT_DELIVERY_STATUSES)[number];

const ROUTINE_RESULT_DELIVERY_REASONS = [
  "expired",
  "connection-gone",
  "refused",
  "send-failed",
  "restart",
  "stopped",
] as const;
export type RoutineResultDeliveryReason = (typeof ROUTINE_RESULT_DELIVERY_REASONS)[number];

interface RoutineResultDestination {
  connectionId: string;
  platform: MessagingPlatform;
  connectionName: string;
  placeId: string;
  placeName: string;
}

export interface RoutineResultDelivery {
  runId: string;
  status: RoutineResultDeliveryStatus;
  reason: RoutineResultDeliveryReason | null;
  attempts: number;
  destination: RoutineResultDestination;
  updatedAt: string;
  sentAt: string | null;
}
