import type { DynamicRecord } from "@marion/contracts/runtime-values";
import {
  booleanAt,
  expect,
  numberAt,
  type Room,
  type RoomContext,
  recordAt,
  recordsAt,
  requireChecks,
  requireReport,
  requireTests,
  stringAt,
} from "./harness";

const compaction = (room: RoomContext) =>
  room.script("compaction-e2e", { report: ".marion-build/compaction-e2e/report.json" });
const budgetCompaction = (room: RoomContext) =>
  room.script("budget-compaction-e2e", { report: ".marion-build/budget-compaction-e2e/report.json" });
const learningLoop = (room: RoomContext) =>
  room.script("learning-loop-e2e", { report: ".marion-build/learning-loop-e2e/report.json" });
const universalSkills = (room: RoomContext) =>
  room.script("universal-skill-sync-e2e", { report: ".marion-build/universal-skill-sync-e2e.json" });

const CONFLICT_TESTS = "src/renderer/src/features/settings/team-skill-conflicts.test.ts";

function threshold(report: DynamicRecord, key: string, limit: number, earlier: readonly number[]): string {
  expect(recordAt(report, key, "below") !== null, `compaction-e2e has no ${key} result.`);
  for (const tokens of [...earlier, limit - 1_000]) {
    const count = numberAt(report, key, "below", String(tokens));
    expect(count === 0, `${key}: ${count} compactions at ${tokens} tokens, below the ${limit} threshold.`);
  }
  const at = numberAt(report, key, "atThreshold");
  expect(at === 1, `${key}: ${at} compactions at ${limit} tokens, not 1.`);
  return `${key}: 0 compactions at ${[...earlier, limit - 1_000].join("/")} tokens, 1 at ${limit}`;
}

function budgetCase(report: DynamicRecord, provider: string): DynamicRecord {
  const found = recordsAt(report, "cases").find((entry) => entry.provider === provider);
  expect(found !== undefined, `budget-compaction-e2e has no ${provider} case.`);
  return found;
}

export const room3: Room = {
  number: 3,
  title: "Repeatable compaction, skills hygiene and the learning loop",
  requirements: [
    {
      id: "3.1",
      text: "Per-bot thresholds fire at the configured value (Reporter 180K, Builder 400K), not at 75K or 120K",
      prove: async (room) => {
        const report = requireReport(await compaction(room));
        return [
          threshold(report, "reporterThreshold", 180_000, [75_000, 120_000]),
          threshold(report, "builderThreshold", 400_000, [120_000, 180_000]),
          `changed setting fires at ${numberAt(report, "changedSetting", "changedThreshold")}`,
        ].join("; ");
      },
    },
    {
      id: "3.2",
      text: "Compaction runs more than once in the same session",
      prove: async (room) => {
        const report = requireReport(await compaction(room));
        const count = numberAt(report, "repeated", "compactions") ?? 0;
        expect(count >= 2, `Only ${count} compactions in the repeat run.`);
        expect(booleanAt(report, "repeated", "sameSession") === true, "The repeat run left its session.");
        const budget = requireReport(await budgetCompaction(room));
        const regrowth = ["codex", "antigravity", "claude"].map((provider) => {
          const value = numberAt(budgetCase(budget, provider), "compactionsAfterRegrowth") ?? 0;
          expect(value >= 2, `${provider} compacted ${value} times after regrowth.`);
          return `${provider} ${value}`;
        });
        return `${count} compactions in one session; after regrowth: ${regrowth.join(", ")}`;
      },
    },
    {
      id: "3.3",
      text: "A crash in the middle of a compaction does not lock compaction out",
      prove: async (room) => {
        const report = requireReport(await compaction(room));
        expect(booleanAt(report, "crash", "reservedBeforeRestart") === true, "The crash run held no reservation.");
        expect(booleanAt(report, "crash", "reservedAfterRestart") === false, "The reservation survived the restart.");
        const after = numberAt(report, "crash", "compactionsAfterRestart") ?? 0;
        expect(after >= 1, "No compaction ran after the restart.");
        return `reservation released at restart; ${after} compaction after it`;
      },
    },
    {
      id: "3.4",
      text: "The handoff makes a structured summary and a failed summary keeps the session alive (ACP and Ollama handoff)",
      prove: async (room) => {
        const report = requireReport(await compaction(room));
        expect(booleanAt(report, "handoffFailure", "sameSession") === true, "A failed summary dropped the session.");
        expect(numberAt(report, "handoffFailure", "notices") === 1, "A failed summary did not show one notice.");
        expect(booleanAt(report, "handoffSuccess", "newSession") === true, "A valid summary did not start a session.");
        expect(booleanAt(report, "handoffSuccess", "checkpointDelivered") === true, "The checkpoint did not arrive.");
        const budget = requireReport(await budgetCompaction(room));
        const acp = budgetCase(budget, "antigravity");
        expect(
          stringAt(acp, "compaction", "status") === "completed",
          "The Antigravity (ACP) handoff did not complete.",
        );
        expect(Array.isArray(acp.errors) && acp.errors.length === 0, "The Antigravity handoff raised errors.");
        return "failed summary: same session and one notice; valid summary: new session with the checkpoint; Antigravity (ACP) handoff completed with no error";
      },
    },
    {
      id: "3.5",
      text: "learning.db keeps inclusion and site, and keeps the cursor when a review fails",
      prove: async (room) =>
        requireChecks(await learningLoop(room), [
          /^a learned memory keeps its inclusion and its site$/u,
          /^a failed review keeps the cursor, and the next review reads the same messages again$/u,
        ]),
    },
    {
      id: "3.6",
      text: "A message over 12 KB is handled",
      prove: async (room) =>
        requireChecks(await learningLoop(room), [/^a newest message over 12 KB is cut, not dropped, in the review$/u]),
    },
    {
      id: "3.7",
      text: "Universal and managed skills upgrade when a new revision ships",
      prove: async (room) => {
        const run = await universalSkills(room);
        const entries = run.entries;
        expect(entries !== null, `universal-skill-sync-e2e wrote no report (exit ${run.exitCode}).`);
        expect(run.exitCode === 0, `universal-skill-sync-e2e exit ${run.exitCode}.`);
        const wanted = [/installs, upgrades, and keeps an owner edit/u, /upgrade when the app ships a new text/u];
        for (const pattern of wanted)
          expect(
            entries.some(
              (entry) => typeof entry.name === "string" && pattern.test(entry.name) && entry.passed === true,
            ),
            `universal-skill-sync-e2e has no passed check that matches ${pattern}.`,
          );
        expect(
          entries.every((entry) => entry.passed === true),
          "A universal skill sync check failed.",
        );
        return `universal-skill-sync-e2e: ${entries.length} checks passed`;
      },
    },
    {
      id: "3.8",
      text: "Skill and memory texts that contradict the structured settings are detected",
      prove: async (room) =>
        requireTests(await room.vitest([CONFLICT_TESTS]), CONFLICT_TESTS, [
          /flags each live text that sabotaged runs/u,
        ]),
    },
    {
      id: "3.9",
      text: "A regressive learned rule is reverted cleanly",
      prove: async (room) =>
        requireChecks(await learningLoop(room), [
          /^a learned change that makes more turns fail is undone once and not made again$/u,
          /^a learned change that makes the provider turn fail is undone$/u,
          /^undo of a learned update restores the exact bytes$/u,
          /^with Full access a bot's own learned skill changes at once, is undone byte for byte after failures, and is not made again$/u,
        ]),
    },
  ],
};
