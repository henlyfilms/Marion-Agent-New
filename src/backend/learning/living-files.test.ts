// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readLivingFiles,
  restoreInstructionsFile,
  splitInstructionsFile,
  unsplitReason,
  writeLearnedFiles,
} from "./living-files";

let workspace = "";
beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "marion-living-"));
});
afterEach(() => rm(workspace, { recursive: true, force: true }));

const file = (name: string) => join(workspace, name);
const read = (name: string) => readFileSync(file(name), "utf8");
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const split = () => run(splitInstructionsFile(workspace, new Date("2026-12-15T10:00:00.000Z")));
const learned = (text: string) => ({ text, updatedAt: "2026-12-15T10:00:00.000Z" });

describe("splitInstructionsFile", () => {
  it("finds plain headings with a colon and headings in capital letters", async () => {
    const original = [
      "You work for Henly.",
      "",
      "WHO YOU ARE",
      "Pip, calm and brief.",
      "",
      "RULES",
      "Run the tests before you report.",
      "",
      "ABOUT THE OWNER",
      "He lives in Warsaw.",
      "",
      "LESSONS LEARNED",
      "Read the first error first.",
      "",
    ].join("\n");
    writeFileSync(file("AGENTS.md"), original);
    expect(await split()).toMatchObject({ status: "split", moved: ["soul", "user", "memory"] });
    expect(read("SOUL.md")).toBe("WHO YOU ARE\nPip, calm and brief.\n\n");
    expect(read("USER.md")).toBe("ABOUT THE OWNER\nHe lives in Warsaw.\n\n");
    expect(read("MEMORY.md")).toBe("LESSONS LEARNED\nRead the first error first.\n");
    expect(read("AGENTS.md")).toBe("You work for Henly.\n\nRULES\nRun the tests before you report.\n\n");
    await run(restoreInstructionsFile(workspace, new Date()));
    expect(read("AGENTS.md")).toBe(original);
  });

  it("splits a file with plain headings", async () => {
    writeFileSync(file("AGENTS.md"), "Rules:\nBe brief.\n\nAbout the owner:\nHe likes tea.\n\nNotes:\nPort 5173.\n");
    expect(await split()).toMatchObject({ status: "split", moved: ["user", "memory"] });
    expect(read("USER.md")).toBe("About the owner:\nHe likes tea.\n\n");
    expect(read("AGENTS.md")).toBe("Rules:\nBe brief.\n\n");
  });

  it("does not read a normal sentence as a heading, and says that the file stays in one part", async () => {
    for (const text of [
      "Always follow these notes:\n- One.\n- Two.\n",
      "Be brief.\nNotes:\nthis line follows with no empty line before the word.\n",
      "Be brief.\n\nUse the notes of the owner:\n- One.\n",
      "Be brief.\n\nIMPORTANT: KEEP THE NOTES OF THE OWNER IN THE FOLDER.\nMore text.\n",
      "Be brief.\n\nThe last line is a label.\n\nNotes:\n",
      "```\nNotes:\n\nMEMORY\ntext\n```\n",
      "OK\n\nTODO\nBe brief.\n",
    ]) {
      writeFileSync(file("AGENTS.md"), text);
      expect(await split(), text).toEqual({ status: "no-sections" });
      expect(read("AGENTS.md")).toBe(text);
      expect(await run(unsplitReason(workspace)), text).toBe("no-sections");
    }
  });

  it("tries again after the owner adds headings, and names why a file stays", async () => {
    writeFileSync(file("AGENTS.md"), "Be brief.\n");
    expect((await split()).status).toBe("no-sections");
    writeFileSync(file("AGENTS.md"), "## Rules\nBe brief.\n\n## Memory\nPort 5173.\n");
    expect(await run(unsplitReason(workspace))).toBeNull();
    writeFileSync(file("MEMORY.md"), "Owner text.\n");
    expect((await split()).status).toBe("kept-existing");
    expect(await run(unsplitReason(workspace))).toBe("kept-existing");
    await rm(file("MEMORY.md"));
    expect((await split()).status).toBe("split");
    expect(await run(unsplitReason(workspace))).toBeNull();
  });

  it("splits a file when Learning already wrote its part, and keeps that part after an undo", async () => {
    const original = "## Rules\nBe brief.\n\n## Memory\nPort 5173.\n";
    writeFileSync(file("AGENTS.md"), original);
    await run(writeLearnedFiles(workspace, [learned("The build runs with bun.")]));
    expect((await split()).status).toBe("split");
    expect(read("MEMORY.md")).toContain("Port 5173.");
    expect(read("MEMORY.md")).toContain("- The build runs with bun.");
    await run(restoreInstructionsFile(workspace, new Date()));
    expect(read("AGENTS.md")).toBe(original);
    expect(read("MEMORY.md")).not.toContain("Port 5173.");
    expect(read("MEMORY.md")).toContain("- The build runs with bun.");
  });
});

describe("writeLearnedFiles", () => {
  const owner = "# Mine\r\n\r\nThis stays ✓ 界";

  it("keeps the owner's text byte for byte, keeps a backup, and removes only its own part", async () => {
    writeFileSync(file("USER.md"), owner, { mode: 0o640 });
    await run(writeLearnedFiles(workspace, [learned("The owner likes tea."), learned("Port 5173 is busy.")]));
    expect(read("USER.md").startsWith(owner)).toBe(true);
    expect(read("USER.md")).toContain("- The owner likes tea.");
    expect(read("MEMORY.md")).toContain("- Port 5173 is busy.");
    expect(statSync(file("USER.md")).mode & 0o777).toBe(0o640);
    const backups = readdirSync(file(".marion/backups"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(file(`.marion/backups/${backups[0]}`), "utf8")).toBe(owner);

    expect(
      await run(writeLearnedFiles(workspace, [learned("The owner likes tea."), learned("Port 5173 is busy.")])),
    ).toEqual({
      written: [],
      skipped: [],
    });
    await run(writeLearnedFiles(workspace, []));
    expect(read("USER.md")).toBe(owner);
    expect(existsSync(file("MEMORY.md"))).toBe(false);
  });

  it("does not give its own part to the prompt, so an item is there one time", async () => {
    writeFileSync(file("USER.md"), `${owner}\n`);
    await run(writeLearnedFiles(workspace, [learned("The owner likes tea."), learned("Port 5173 is busy.")]));
    const files = await run(readLivingFiles(workspace));
    expect(files.map((entry) => entry.kind)).toEqual(["user"]);
    expect(files[0]?.text).toContain("This stays ✓ 界");
    expect(files[0]?.text).not.toContain("likes tea");
  });

  it("leaves a file with a damaged marker and a linked file as they are", async () => {
    const damaged = "Mine\n<!-- marion:learned:start -->\n- old\n";
    writeFileSync(file("USER.md"), damaged);
    writeFileSync(file("target.md"), "Linked.\n");
    symlinkSync(file("target.md"), file("MEMORY.md"));
    const result = await run(
      writeLearnedFiles(workspace, [learned("The owner likes tea."), learned("Port 5173 is busy.")]),
    );
    expect(result).toEqual({
      written: [],
      skipped: [
        { file: "USER.md", reason: "damaged" },
        { file: "MEMORY.md", reason: "not-a-file" },
      ],
    });
    expect(read("USER.md")).toBe(damaged);
    expect(read("target.md")).toBe("Linked.\n");
  });
});
