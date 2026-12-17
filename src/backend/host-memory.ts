import type { MemoryWorkload } from "@marion/contracts/ipc";

export type HostMemoryLevel = "ok" | "low" | "critical";

export interface HostMemory {
  level(workload?: MemoryWorkload): HostMemoryLevel;
  turnLimit(): number | null;
  reserveTurn(): () => void;
  subscribe(listener: () => void): () => void;
  noteWaiting?(workload: MemoryWorkload): void;
  readonly hostedPlan: boolean;
  readonly quietHolds?: boolean;
}
