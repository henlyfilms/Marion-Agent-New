import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MarionExportParseError, parseMarionBotsExport } from "./bots-export-parser";

const fixture = readFileSync(new URL("./test-fixtures/synthetic-bots-export.md", import.meta.url), "utf8");

function parseError(markdown: string): MarionExportParseError {
  try {
    parseMarionBotsExport(markdown);
  } catch (error) {
    if (error instanceof MarionExportParseError) return error;
    throw error;
  }
  throw new Error("The export was accepted.");
}

describe("parseMarionBotsExport", () => {
  const exported = parseMarionBotsExport(fixture);
  const [pip, quokka] = exported.bots;

  it("reads every bot, memory, skill and routine", () => {
    expect(exported.bots.map((bot) => bot.name)).toEqual(["Pip Sparrow (Test Lab)", "Quokka"]);
    expect(exported.bots.flatMap((bot) => bot.memories)).toHaveLength(5);
    expect(exported.bots.flatMap((bot) => bot.skills)).toHaveLength(3);
    expect(exported.bots.flatMap((bot) => bot.routines)).toHaveLength(3);
    expect(exported.universalMemories.map((memory) => memory.id)).toEqual(["umem_testOnly0001"]);
    expect(exported.universalSkills.map((skill) => skill.name)).toEqual(["Sample universal skill"]);
    expect(exported.archivedBotCount).toBe(1);
    expect(exported.exportedAt).toBe("2030-01-02T03:04:05Z");
  });

  it("reads the global defaults, with a provider that has no default", () => {
    expect(exported.defaultChatProvider).toBe("gemini");
    expect(exported.providerDefaults).toEqual([
      { provider: "codex", model: "test-codex-model", effort: "medium" },
      { provider: "gemini", model: "test-gemini-model", effort: "low" },
      { provider: "claude", model: null, effort: null },
    ]);
  });

  it("keeps a nested code block inside a four-backtick block", () => {
    expect(pip?.skills[0]?.body).toBe("- Put code in a fenced block:\n```sql\nSELECT 1;\n```\n- Keep it short.");
  });

  it("reads null cells, numbered timestamps, lists and integrations", () => {
    expect(pip?.job).toBe("");
    expect(pip?.role).toBeNull();
    expect(pip?.createdAt).toBe("2030-01-01T00:00:00.000000Z");
    expect(pip?.integrations).toEqual([]);
    expect(pip?.chatProvider).toBe("gemini");
    expect(pip?.chatEffort).toBe("high");
    expect(pip?.pinned).toBe(true);
    expect(quokka?.integrations).toEqual(["gmail"]);
    expect(quokka?.stemColor).toBeNull();
    expect(quokka?.sortPosition).toBeNull();
    expect(quokka?.chatProvider).toBeNull();
    expect(quokka?.appAccess).toEqual(["sample"]);
    expect(quokka?.isPrimary).toBe(true);
  });

  it("reads the routine tables", () => {
    expect(pip?.routines[0]).toMatchObject({
      id: "rt_testAlpha001",
      schedule: "5 9 3 1 *",
      timezone: "America/Los_Angeles",
      enabled: true,
      lastRunAt: "2030-01-03T17:05:00.000000Z",
      prompt: "Run only on January 3, 2030. Say hello to the sample team.",
    });
    expect(quokka?.routines[0]).toMatchObject({ timezone: null, enabled: false, lastRunAt: null, createdAt: null });
  });

  it("refuses a file that is not an export", () => {
    expect(parseError("# Something else\n").line).toBe(1);
  });

  it("refuses an id that is used twice", () => {
    expect(parseError(fixture.replaceAll("mem_testBravo002", "mem_testBravo001")).reason).toContain("mem_testBravo001");
  });

  it("refuses a text block with no end", () => {
    const cut = fixture.slice(0, fixture.indexOf("You are Quokka."));
    expect(parseError(cut).reason).toBe("The text block has no end.");
  });

  it("refuses a heading that does not match the bot name", () => {
    expect(parseError(fixture.replace("### Quokka", "### Wombat")).reason).toContain("Wombat");
  });
});
