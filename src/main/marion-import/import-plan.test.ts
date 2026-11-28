import { readFileSync } from "node:fs";
import { MARION_IMPORT_NORMALIZATIONS, type MarionImportNormalizationId } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { parseMarionBotsExport } from "./bots-export-parser";
import {
  firstWordName,
  type MarionImportPlan,
  type MarionLedgerEntries,
  marionLedgerKey,
  type PlannedStep,
  parenthesizedLabel,
  planMarionImport,
  planSteps,
  splitMemoryText,
} from "./import-plan";

const fixture = readFileSync(new URL("./test-fixtures/synthetic-bots-export.md", import.meta.url), "utf8");
const exported = parseMarionBotsExport(fixture);
const ALL = new Set<MarionImportNormalizationId>(MARION_IMPORT_NORMALIZATIONS);

function plan(
  options: {
    ledger?: MarionLedgerEntries;
    localIds?: ReadonlySet<string>;
    normalizations?: ReadonlySet<MarionImportNormalizationId>;
  } = {},
): MarionImportPlan {
  return planMarionImport(exported, {
    ledger: options.ledger ?? {},
    localIds: options.localIds ?? new Set(),
    normalizations: options.normalizations ?? ALL,
    timezone: "Europe/Paris",
  });
}

function ledgerOf(planned: MarionImportPlan): { ledger: MarionLedgerEntries; localIds: Set<string> } {
  const ledger: Record<string, { localId: string; hash: string; importedAt: string }> = {};
  for (const step of planSteps(planned))
    if (step.action !== "skip" || step.reason === null)
      ledger[step.key] = { localId: `local-${step.sourceId}`, hash: step.hash, importedAt: "2030-01-05T00:00:00Z" };
  return { ledger, localIds: new Set(Object.values(ledger).map((entry) => entry.localId)) };
}

function actions(steps: readonly PlannedStep<unknown>[]): string[] {
  return steps.map((step) => `${step.action}:${step.reason ?? ""}`);
}

describe("planMarionImport", () => {
  const first = plan();
  const [pip, quokka] = first.agents;

  it("creates every entity on the first run, with source keys", () => {
    expect(first.counts).toEqual({ create: 16, update: 0, skip: 0 });
    expect(pip?.profile.key).toBe("marion-agent-export:agent:bot_testAlpha001");
    expect(marionLedgerKey("memory", "mem_1")).toBe("marion-agent-export:memory:mem_1");
  });

  it("orders agents by the sort position, with no position last", () => {
    expect(first.agents.map((agent) => agent.sourceName)).toEqual(["Pip Sparrow (Test Lab)", "Quokka"]);
  });

  it("maps the profile and keeps the stored provider and model", () => {
    expect(pip?.profile.payload).toMatchObject({
      name: "Pip",
      title: "Test Lab",
      description: "A sample agent that tests the importer.",
      instructions: "You are Pip. Test the sample importer.\n\nRules:\n- Keep replies short.",
      avatarColor: "#b474f4",
      avatarShape: "gem",
      avatarGlow: true,
      avatarStemColor: "#69864a",
      executive: false,
      pinned: true,
      runtime: { provider: "antigravity", model: "test-gemini-model", effort: "medium" },
    });
    expect(quokka?.profile.payload).toMatchObject({
      name: "Quokka",
      title: "Sample Lead",
      avatarColor: "#00aa33",
      avatarShape: "marionberry",
      avatarGlow: false,
      avatarStemColor: null,
      executive: true,
      runtime: { provider: null, model: null, effort: null },
    });
  });

  it("keeps the stored values when the owner turns the proposals off", () => {
    const kept = plan({ normalizations: new Set() }).agents[0];
    expect(kept?.profile.payload).toMatchObject({
      name: "Pip Sparrow (Test Lab)",
      title: "",
      runtime: { provider: "antigravity", model: "test-gemini-model", effort: "high" },
    });
    expect(kept?.routines.map((routine) => routine.payload.active)).toEqual([true, true]);
  });

  it("lists the proposals from the data", () => {
    expect(first.normalizations).toEqual([
      { id: "medium-effort", changes: [{ subject: "Pip Sparrow (Test Lab)", from: "high", to: "medium" }] },
      {
        id: "short-names",
        changes: [{ subject: "Pip Sparrow (Test Lab)", from: "Pip Sparrow (Test Lab)", to: "Pip" }],
      },
      { id: "label-from-name", changes: [{ subject: "Pip Sparrow (Test Lab)", from: "", to: "Test Lab" }] },
      {
        id: "disable-past-one-time-routines",
        changes: [{ subject: "Pip Sparrow (Test Lab)", from: "One-time sample wake-up", to: "off" }],
      },
      {
        id: "disable-old-path-routines",
        changes: [{ subject: "Pip Sparrow (Test Lab)", from: "Sample log watch", to: "off" }],
      },
    ]);
  });

  it("maps routines to cron schedules and turns off the proposed ones", () => {
    expect(pip?.routines.map((routine) => routine.payload)).toEqual([
      {
        name: "One-time sample wake-up",
        instruction: "Run only on January 3, 2030. Say hello to the sample team.",
        active: false,
        timezone: "America/Los_Angeles",
        expression: "5 9 3 1 *",
      },
      {
        name: "Sample log watch",
        instruction: "Read the last lines of server.log and report new errors.",
        active: false,
        timezone: "America/Los_Angeles",
        expression: "0 */4 * * *",
      },
    ]);
    expect(quokka?.routines[0]?.payload).toMatchObject({ active: false, timezone: "Europe/Paris" });
  });

  it("gives a shared skill name the agent name and keeps the body", () => {
    expect(pip?.skills.map((skill) => skill.payload.name)).toEqual(["Lessons learned (Pip)", "Sample triage"]);
    expect(quokka?.skills[0]?.payload.name).toBe("Lessons learned (Quokka)");
    expect(pip?.skills[0]?.payload.body).toContain("```sql\nSELECT 1;\n```");
  });

  it("marks exact and near duplicate memories in each agent", () => {
    expect(pip?.duplicates).toEqual([
      {
        agentSourceId: "bot_testAlpha001",
        memorySourceId: "mem_testAlpha002",
        duplicateOf: "mem_testAlpha001",
        match: "exact",
      },
      {
        agentSourceId: "bot_testAlpha001",
        memorySourceId: "mem_testAlpha003",
        duplicateOf: "mem_testAlpha001",
        match: "near",
      },
    ]);
    expect(quokka?.duplicates).toEqual([]);
    expect(pip?.memories[1]?.payload).toEqual({
      text: "User wants short replies.",
      source: "learned",
      createdAt: "2030-01-01T00:10:00.000000Z",
      part: null,
    });
  });

  it("locks the universal memory and sets the model defaults without Claude", () => {
    expect(first.universalMemories[0]?.payload).toEqual({
      text: "Sample rule: always start the sample tool in sample mode.",
      locked: true,
    });
    expect(first.modelDefaults?.payload).toEqual({
      provider: "antigravity",
      providers: {
        codex: { model: "test-codex-model", effort: "medium" },
        antigravity: { model: "test-gemini-model", effort: "low" },
      },
    });
  });

  it("warns about what it cannot import", () => {
    const text = first.warnings.join("\n");
    expect(text).toContain("Quokka: the old app connected gmail.");
    expect(text).toContain("Quokka: the shape octopus is not known.");
    expect(text).toContain("the routine Sample log watch reads files of the old app");
    expect(text).toContain("archived agents");
  });

  it("changes nothing on a second run of the same export", () => {
    const { ledger, localIds } = ledgerOf(first);
    const second = plan({ ledger, localIds });
    expect(second.counts).toEqual({ create: 0, update: 0, skip: 16 });
    expect(new Set(planSteps(second).map((step) => step.reason))).toEqual(new Set(["unchanged"]));
    expect(planSteps(second).map((step) => step.localId)).toEqual(
      planSteps(second).map((step) => `local-${step.sourceId}`),
    );
  });

  it("updates only the entities whose content changed", () => {
    const { ledger, localIds } = ledgerOf(first);
    const changed = plan({ ledger, localIds, normalizations: new Set(["short-names", "label-from-name"]) });
    expect(changed.counts.update).toBe(3);
    expect(actions(changed.agents[0]?.routines ?? [])).toEqual(["update:", "update:"]);
    expect(changed.agents[0]?.profile.action).toBe("update");
    expect(changed.agents[0]?.profile.localId).toBe("local-bot_testAlpha001");
  });

  it("does not bring back an agent that was removed after the import", () => {
    const { ledger, localIds } = ledgerOf(first);
    localIds.delete("local-bot_testBravo001");
    const again = plan({ ledger, localIds });
    expect(actions([again.agents[1]?.profile].flatMap((step) => (step ? [step] : [])))).toEqual([
      "skip:removed-locally",
    ]);
    expect(actions(again.agents[1]?.memories ?? [])).toEqual(["skip:parent-skipped", "skip:parent-skipped"]);
    expect(again.warnings.join("\n")).toContain("Quokka: you removed this agent after the last import.");
  });

  it("finds the short name and the label", () => {
    expect(firstWordName("Jane Doe")).toBe("Jane");
    expect(firstWordName("Solo")).toBe("Solo");
    expect(parenthesizedLabel("Robin (Sample Life)")).toBe("Sample Life");
    expect(parenthesizedLabel("Robin")).toBeNull();
  });

  it("splits a long memory into parts with their own ledger keys", () => {
    const sentence = "The sample team keeps every sample report in the shared sample folder for review.";
    const long = Array.from({ length: 10 }, () => sentence).join(" ");
    const [bot] = exported.bots;
    if (!bot) throw new Error("The fixture has no bot.");
    const longExport = {
      ...exported,
      bots: [
        {
          ...bot,
          memories: [{ id: "mem_testLong001", source: "chat", createdAt: "2030-01-01T00:00:00Z", text: long }],
        },
      ],
    };
    const options = { ledger: {}, localIds: new Set<string>(), normalizations: ALL, timezone: "Europe/Paris" };
    const split = planMarionImport(longExport, options).agents[0]?.memories ?? [];
    expect(split.map((step) => step.key)).toEqual([
      "marion-agent-export:memory:mem_testLong001#1",
      "marion-agent-export:memory:mem_testLong001#2",
    ]);
    expect(split.every((step) => step.action === "create" && step.payload.text.length <= 500)).toBe(true);
    expect(split.map((step) => step.payload.part)).toEqual([
      { index: 1, total: 2 },
      { index: 2, total: 2 },
    ]);
    const ledger = Object.fromEntries(
      split.map((step) => [step.key, { localId: `local-${step.sourceId}`, hash: step.hash, importedAt: "x" }]),
    );
    const again = planMarionImport(longExport, {
      ...options,
      ledger,
      localIds: new Set(Object.values(ledger).map((entry) => entry.localId)),
    });
    expect(again.agents[0]?.memories.map((step) => step.reason)).toEqual(["unchanged", "unchanged"]);
  });
});

describe("splitMemoryText", () => {
  it("keeps a short memory as it is", () => {
    expect(splitMemoryText("Short sample.", 500)).toEqual(["Short sample."]);
  });

  it("splits at sentence boundaries and marks each part", () => {
    const parts = splitMemoryText("One sample sentence. Two sample sentence! Three sample sentence?", 40);
    expect(parts).toEqual([
      "One sample sentence. (part 1/3)",
      "Two sample sentence! (part 2/3)",
      "Three sample sentence? (part 3/3)",
    ]);
  });

  it("splits a long sentence at word boundaries and keeps every word", () => {
    const text = Array.from({ length: 60 }, (_, index) => `word${index}`).join(" ");
    const parts = splitMemoryText(text, 100);
    expect(parts.every((part) => part.length <= 100)).toBe(true);
    expect(parts.map((part) => part.replace(/ \(part \d+\/\d+\)$/u, "")).join(" ")).toBe(text);
  });
});
