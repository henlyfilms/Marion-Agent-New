import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeHostSkillLearning, hostSkillLearning, parseSkillLearningPreference } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SkillLearningPreferenceStore } from "./skill-learning-preference-store";

describe("SkillLearningPreferenceStore", () => {
  let folder = "";
  let path = "";

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "marion-skill-learning-"));
    path = join(folder, "marion-skill-learning-v1.json");
  });

  afterEach(() => rm(folder, { recursive: true, force: true }));

  const load = async () => {
    const store = new SkillLearningPreferenceStore(path);
    await Effect.runPromise(store.load());
    return store;
  };

  it.each([
    { stored: "ask", mode: "automatic" },
    { stored: "automatic", mode: "automatic" },
    { stored: "off", mode: "off" },
    { stored: "other", mode: "automatic" },
  ])("reads a stored $stored as $mode", async ({ stored, mode }) => {
    await writeFile(path, JSON.stringify({ version: 1, mode: stored }));
    expect((await load()).get()).toEqual({ mode });
  });

  it("is Automatic with no file and keeps Off after a restart", async () => {
    const store = await load();
    expect(store.get()).toEqual({ mode: "automatic" });
    await Effect.runPromise(store.set({ mode: "off" }));
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: 1, mode: "off" });
    expect((await load()).get()).toEqual({ mode: "off" });
  });

  it("offers only Automatic and Off, also when an older server still offers Ask first", () => {
    expect(hostSkillLearning({ mode: "automatic" }).choices).toEqual(["automatic", "off"]);
    expect(decodeHostSkillLearning({ mode: "ask", choices: ["automatic", "ask", "off"] })).toEqual({
      mode: "automatic",
      choices: ["automatic", "off"],
    });
  });

  it("reads Ask first from an older client or an older export as Automatic", () => {
    expect(parseSkillLearningPreference({ mode: "ask" })).toEqual({ mode: "automatic" });
    expect(() => parseSkillLearningPreference({ mode: "other" })).toThrow();
  });
});
