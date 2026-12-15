import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { expect, type Room, type RoomContext, recordsAt, requireChecks, requireReport, stringAt } from "./harness";

const quotaFailover = (room: RoomContext) =>
  room.script("antigravity-quota-failover-e2e", { report: ".marion-build/antigravity-quota-failover-e2e/report.json" });
const teammateReply = (room: RoomContext) =>
  room.script("teammate-reply-e2e", { report: ".marion-build/teammate-reply-e2e/report.json" });
const keepAwake = (room: RoomContext) =>
  room.script("keep-awake-e2e", { report: ".marion-build/keep-awake-e2e/report.json" });
const backupFailover = (room: RoomContext) =>
  room.script("backup-model-failover-e2e", { report: ".marion-build/backup-model-failover-e2e/report.json" });

function quotaCase(report: DynamicRecord, name: string): DynamicRecord {
  const found = recordsAt(report, "cases").find((entry) => entry.name === name);
  expect(found !== undefined, `antigravity-quota-failover-e2e has no case "${name}".`);
  return found;
}

function promptModels(entry: DynamicRecord): string[] {
  return recordsAt(entry, "prompts").map((prompt) => stringAt(prompt, "model") ?? "none");
}

export const room2: Room = {
  number: 2,
  title: "Quota hold, failover and teammate reply reliability",
  requirements: [
    {
      id: "2.1",
      text: "A Gemini 429 on a hold agent after work started holds the turn and does not fail over",
      prove: async (room) => {
        const report = requireReport(await quotaFailover(room));
        const proofs: string[] = [];
        for (const name of [
          "429 after work, hold policy, waits for the reset",
          "quota after work, hold policy with automatic backups, waits for the reset",
        ]) {
          const entry = quotaCase(report, name);
          expect(entry.passed === true, `The case "${name}" did not pass.`);
          const models = promptModels(entry);
          expect(models.length === 1, `"${name}" sent the work to ${models.join(", ")}: it did not hold.`);
          expect(!models.some((model) => model.startsWith("claude")), `"${name}" moved the work to a Claude model.`);
          proofs.push(`"${name}": one prompt to ${models[0]}, no backup`);
        }
        const backup = requireChecks(await backupFailover(room), [
          /^a hold policy keeps started work on its own model through a mid-turn limit$/u,
          /^a hold policy does not use the quota fallback chain$/u,
          /^automatic backup off holds started work until the reset$/u,
        ]);
        return `${proofs.join("; ")}; ${backup}`;
      },
    },
    {
      id: "2.2",
      text: "A teammate asked with expectsReply that starts a Builder answers the Lead with the real final report",
      prove: async (room) =>
        requireChecks(await teammateReply(room), [
          /^A Builder started in the turn holds the answer, and the final report turn answers the request once$/u,
          /^Two Builders: the answer waits for both reports and holds both$/u,
          /^No double relay when the bot also used send_message$/u,
          /^The Builder hold survives an app restart and the report answers the request$/u,
          /^A Builder that ends while its start turn still runs gives one answer, no hang$/u,
        ]),
    },
    {
      id: "2.3",
      text: "settleOrphanedTurn and an early turn/completed race notify the requester cleanly",
      prove: async (room) =>
        requireChecks(await teammateReply(room), [
          /^settleOrphanedTurn answers the requester with one failure note$/u,
          /^An early turn\/completed before turn\/start returns gives one failure note$/u,
          /^A steered request on a turn that completes without answering it gets one failure note$/u,
          /^A hold whose report turn a restart cut off ends in one failure note at boot$/u,
        ]),
    },
    {
      id: "2.4",
      text: "hasActiveWork() stays non-empty during active Builders and open waits",
      prove: async (room) =>
        requireChecks(await keepAwake(room), [
          /^A running Builder after the bot's turn ended keeps the computer awake and blocks a restart$/u,
          /^An open agent wait keeps the computer awake but does not block an update restart$/u,
          /^The power blocker is released when the Builder ends$/u,
          /^The power blocker is released when the wait is closed$/u,
        ]),
    },
  ],
};
