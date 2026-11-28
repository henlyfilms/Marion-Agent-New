import { isQueueDelivery, isQueueSnapshot, type QueueSnapshot } from "../ipc-queue";
import { isDynamicRecord, isString } from "../runtime-values";

export const AGENT_ACTIVE_QUEUES_CAPABILITY = "agent-active-queues-v1";

export const AGENT_ACTIVE_QUEUES_LIMIT = 1_000;

export const ACTIVE_QUEUE_STATUSES: ReadonlySet<string> = new Set(["queued", "starting", "running", "failed"]);

export interface AgentActiveQueues {
  queues: QueueSnapshot[];
  omitted: string[];
}

function isAgentActiveQueues(value: unknown): value is AgentActiveQueues {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.queues) &&
    value.queues.every(
      (entry) =>
        isQueueSnapshot(entry) &&
        entry.deliveries.every((item) => isQueueDelivery(item) && ACTIVE_QUEUE_STATUSES.has(item.status)),
    ) &&
    Array.isArray(value.omitted) &&
    value.omitted.every(isString)
  );
}

export function decodeAgentActiveQueues(value: unknown): AgentActiveQueues {
  if (!isAgentActiveQueues(value)) throw new Error("Invalid agent queues.");
  return value;
}
