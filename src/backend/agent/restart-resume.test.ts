import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import { RESTART_RESUME_LIMIT } from "./boot-recovery";

const AGENT = "agent-0f8fad5b-d9cb-469f-a165-70867728950e";
const opened: OpenBotDatabase[] = [];
const roots: string[] = [];

async function openMailbox(root?: string) {
  const userData = root ?? (await mkdtemp(join(tmpdir(), "marion-restart-resume-")));
  if (!root) roots.push(userData);
  const database = new OpenBotDatabase(userData);
  opened.push(database);
  const mailbox = new MailboxStore(userData, join(userData, "shared"), database);
  await Effect.runPromise(mailbox.initialize());
  return { mailbox, userData, database };
}

async function runningRoutineDelivery(mailbox: MailboxStore, turnId: string): Promise<string> {
  const receipt = await Effect.runPromise(
    mailbox.enqueue({
      sender: {
        kind: "routine",
        routineId: "routine-1",
        runId: `run-${turnId}`,
        routineName: "Check-in morning",
        scheduledFor: "2026-11-28T08:00:00.000Z",
      },
      recipientAgentIds: [AGENT],
      text: "Check in.",
      draftIds: [],
      sourcePaths: [],
      replyToMessageId: null,
    }),
  );
  const deliveryId = receipt.deliveries[0]?.id;
  if (!deliveryId) throw new Error("No delivery.");
  await Effect.runPromise(mailbox.markStarting(deliveryId));
  await Effect.runPromise(mailbox.markRunning(deliveryId, turnId));
  return deliveryId;
}

afterEach(async () => {
  for (const database of opened.splice(0)) database.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("resume after a restart", () => {
  it("resumes interrupted routine work at most twice, and the count survives a restart", async () => {
    const first = await openMailbox();
    const deliveryId = await runningRoutineDelivery(first.mailbox, "turn-1");
    expect(await Effect.runPromise(first.mailbox.requeueAfterRestart(deliveryId, true))).toBe(true);
    expect(first.mailbox.restartResumes(deliveryId)).toBe(1);
    await Effect.runPromise(first.mailbox.markStarting(deliveryId));
    await Effect.runPromise(first.mailbox.markRunning(deliveryId, "turn-2"));
    first.database.close();
    opened.splice(opened.indexOf(first.database), 1);

    const second = await openMailbox(first.userData);
    expect(second.mailbox.restartResumes(deliveryId)).toBe(1);
    expect(await Effect.runPromise(second.mailbox.requeueAfterRestart(deliveryId, true))).toBe(true);
    expect(second.mailbox.restartResumes(deliveryId)).toBe(RESTART_RESUME_LIMIT);
    await Effect.runPromise(second.mailbox.markStarting(deliveryId));
    await Effect.runPromise(second.mailbox.markRunning(deliveryId, "turn-3"));
    expect(await Effect.runPromise(second.mailbox.requeueAfterRestart(deliveryId, true))).toBe(false);
  });

  it("does not resume work that waited for the owner's approval, also after a restart", async () => {
    const first = await openMailbox();
    const deliveryId = await runningRoutineDelivery(first.mailbox, "turn-1");
    first.mailbox.markApprovalWait([deliveryId], true);
    first.database.close();
    opened.splice(opened.indexOf(first.database), 1);

    const second = await openMailbox(first.userData);
    expect(second.mailbox.waitedForApproval(deliveryId)).toBe(true);
    expect(await Effect.runPromise(second.mailbox.requeueAfterRestart(deliveryId, true))).toBe(false);
    second.mailbox.markApprovalWait([deliveryId], false);
    expect(second.mailbox.waitedForApproval(deliveryId)).toBe(false);
    expect(await Effect.runPromise(second.mailbox.requeueAfterRestart(deliveryId, true))).toBe(true);
  });

  it("does not resume a delivery that is not running", async () => {
    const { mailbox } = await openMailbox();
    const deliveryId = await runningRoutineDelivery(mailbox, "turn-1");
    expect(await Effect.runPromise(mailbox.requeueAfterRestart(deliveryId, true))).toBe(true);
    expect(await Effect.runPromise(mailbox.requeueAfterRestart(deliveryId, true))).toBe(false);
  });
});
