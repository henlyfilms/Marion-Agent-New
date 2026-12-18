// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LearningPreferenceStore } from "./learning-preference-store";

let directory = "";
let path = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "marion-learning-preference-"));
  path = join(directory, "learning.json");
});
afterEach(() => rm(directory, { recursive: true, force: true }));

async function open(): Promise<LearningPreferenceStore> {
  const store = new LearningPreferenceStore(path);
  await Effect.runPromise(store.load());
  return store;
}

describe("LearningPreferenceStore", () => {
  it("learns after every response and cleans up weekly in a new profile", async () => {
    expect((await open()).settings()).toEqual({
      enabled: true,
      consolidation: true,
      learnEveryTurn: true,
      agentsOff: [],
      channelSearch: false,
      otherChatsSearch: false,
      skillProposals: false,
    });
  });

  it("moves an old profile to automatic learning once, and keeps a later choice of the owner", async () => {
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        enabled: false,
        consolidation: false,
        autoSaveMemories: false,
        learnEveryTurn: false,
        agentsOff: ["pip"],
        lastConsolidationAt: 7,
      }),
    );
    const moved = await open();
    expect(moved.settings()).toEqual({
      enabled: false,
      consolidation: true,
      learnEveryTurn: true,
      agentsOff: ["pip"],
      channelSearch: false,
      otherChatsSearch: false,
      skillProposals: false,
    });
    expect(moved.lastConsolidationAt()).toBe(7);
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ automatic: true, learnEveryTurn: true });
    await Effect.runPromise(moved.set({ ...moved.settings(), consolidation: false, learnEveryTurn: false }));
    expect((await open()).settings()).toMatchObject({ consolidation: false, learnEveryTurn: false });
  });

  it("keeps the search and skill switches off until the owner turns them on, and saves them", async () => {
    const store = await open();
    await Effect.runPromise(store.set({ ...store.settings(), channelSearch: true, skillProposals: true }));
    expect((await open()).settings()).toMatchObject({
      channelSearch: true,
      otherChatsSearch: false,
      skillProposals: true,
    });
  });
});
