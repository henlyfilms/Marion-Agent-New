import { isConversationWorkRun } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import {
  type CoderCompletion,
  type CoderRunStart,
  coderContinuationRoutesSchema,
} from "../backend/agent/personal-tools";

export interface CoderRecoveryEntry {
  agentId: string;
  reported?: true;
  recovery: NonNullable<CoderRunStart["recovery"]>;
}

export interface CoderRecoveryState {
  runs: Record<string, CoderRecoveryEntry>;
}

export function decodeCoderRecovery(value: unknown): CoderRecoveryState | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !isDynamicRecord(value.runs)) return null;
  const runs: CoderRecoveryState["runs"] = {};
  for (const [id, entry] of Object.entries(value.runs)) {
    if (!/^[a-f0-9]{16}$/u.test(id) || !isDynamicRecord(entry) || typeof entry.agentId !== "string") continue;
    const recovery = entry.recovery;
    if (
      !isDynamicRecord(recovery) ||
      typeof recovery.threadId !== "string" ||
      typeof recovery.turnId !== "string" ||
      typeof recovery.handoff !== "string" ||
      recovery.handoff.length > 40_000 ||
      !isConversationWorkRun(recovery.card) ||
      recovery.card.id !== id ||
      recovery.card.kind !== "coder"
    )
      continue;
    const storedCompletion = recovery.completion;
    let completion: CoderCompletion | undefined;
    if (storedCompletion !== undefined) {
      if (
        !isDynamicRecord(storedCompletion) ||
        typeof storedCompletion.text !== "string" ||
        storedCompletion.text.length > 50_000 ||
        !isConversationWorkRun(storedCompletion.card) ||
        storedCompletion.card.id !== id ||
        storedCompletion.card.kind !== "coder" ||
        storedCompletion.card.status === "running"
      )
        continue;
      const routes = coderContinuationRoutesSchema.safeParse(storedCompletion.continuationRoutes);
      completion = {
        card: storedCompletion.card,
        text: storedCompletion.text,
        ...(routes.success && storedCompletion.card.status === "failed" ? { continuationRoutes: routes.data } : {}),
      };
    }
    runs[id] = {
      agentId: entry.agentId,
      ...(entry.reported === true && completion?.continuationRoutes ? { reported: true } : {}),
      recovery: {
        threadId: recovery.threadId,
        turnId: recovery.turnId,
        card: recovery.card,
        handoff: recovery.handoff,
        ...(completion ? { completion } : {}),
      },
    };
  }
  return { runs };
}
