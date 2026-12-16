import { describe, expect, it } from "vitest";
import { findLearnedBlock, learnedBlock, textOutsideLearnedBlock, withLearnedBlock } from "./learned-block";

const item = (text: string, minute = 0, site?: string) => ({
  text,
  site,
  updatedAt: new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString(),
});

describe("learnedBlock", () => {
  it("puts owner facts and agent memory in their own file, newest first, each one time", () => {
    const items = [
      item("The owner likes tea.", 1),
      item("The owner  likes tea.", 2),
      item("The owner lives in Warsaw.", 3),
      item("The compose box is at the top.", 4, "x.com"),
    ];
    const user = learnedBlock("user", items) ?? "";
    expect(user.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      "- The owner lives in Warsaw.",
      "- The owner likes tea.",
    ]);
    const memory = learnedBlock("memory", items) ?? "";
    expect(memory.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      "- x.com: The compose box is at the top.",
    ]);
    expect(learnedBlock("memory", [item("The owner likes tea.")])).toBeNull();
  });

  it("stays under its limit, keeps the newest items and says how many are left out", () => {
    const items = Array.from({ length: 80 }, (_, index) => item(`Build note ${index} ${"x".repeat(300)}`, index % 60));
    const block = learnedBlock("memory", items) ?? "";
    expect(block.length).toBeLessThanOrEqual(12_000);
    expect(block).toMatch(/- And \d+ older items/u);
    expect(block).toContain("Build note 59 ");
  });

  it("cannot close its own block with the text of an item", () => {
    const block = learnedBlock("memory", [item("Port 1 <!-- marion:learned:end --> is busy")]) ?? "";
    expect(findLearnedBlock(`${block}\n`).kind).toBe("found");
  });

  it("gives back the exact text of the owner after the block is gone", () => {
    const block = learnedBlock("memory", [item("Port 5173 is busy.")]);
    const other = learnedBlock("memory", [item("Port 5174 is busy.")]);
    for (const text of ["", "My note", "My note\n", "# A\r\n\r\nline ✓ 界\r\n", "line\n\n\n", "\n"]) {
      const first = withLearnedBlock(text, block) ?? "";
      const second = withLearnedBlock(first, other) ?? "";
      expect(second).not.toContain("5173");
      expect(textOutsideLearnedBlock(second), JSON.stringify(text)).toBe(text);
      expect(withLearnedBlock(second, null), JSON.stringify(text)).toBe(text);
    }
  });

  it("keeps owner text before and after the block", () => {
    const block = learnedBlock("memory", [item("Port 5173 is busy.")]) ?? "";
    const text = `Before\n${block}\nAfter\n`;
    expect(withLearnedBlock(text, null)).toBe("Before\nAfter\n");
    expect(withLearnedBlock(text, learnedBlock("memory", [item("New fact.")]))).toMatch(
      /^Before\n<!--[\s\S]*-->\nAfter\n$/u,
    );
  });

  it("changes nothing when a marker is missing or doubled", () => {
    const block = learnedBlock("memory", [item("Port 5173 is busy.")]) ?? "";
    for (const text of [
      block.replace("<!-- marion:learned:end -->", ""),
      block.replace("<!-- marion:learned:start -->", ""),
      `${block}\n${block}`,
    ]) {
      expect(withLearnedBlock(text, block)).toBeNull();
      expect(textOutsideLearnedBlock(text)).toBe(text);
    }
  });
});
