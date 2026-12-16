import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { createGeminiReservePreferenceStore, geminiReserveControl } from "./gemini-reserve-preference-store";

const tempDirs: string[] = [];

async function reservePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "marion-gemini-reserve-test-"));
  tempDirs.push(dir);
  return join(dir, "marion-gemini-reserve-v1.json");
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("gemini-reserve-preference-store", () => {
  it("starts at 15 % and keeps a saved value", async () => {
    const path = await reservePath();
    const store = createGeminiReservePreferenceStore(path);
    await Effect.runPromise(store.load());
    expect(store.get()).toEqual({ percent: 15 });

    await Effect.runPromise(store.set({ percent: 0 }));
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: 1, percent: 0 });

    const reopened = createGeminiReservePreferenceStore(path);
    await Effect.runPromise(reopened.load());
    expect(reopened.get()).toEqual({ percent: 0 });
  });

  it("keeps the default for a value outside 0 to 50", async () => {
    const path = await reservePath();
    await writeFile(path, JSON.stringify({ version: 1, percent: 60 }), "utf8");
    const store = createGeminiReservePreferenceStore(path);
    await Effect.runPromise(store.load());
    expect(store.get()).toEqual({ percent: 15 });
  });

  it("tells the guard only when the reserve changes", async () => {
    const path = await reservePath();
    const store = createGeminiReservePreferenceStore(path);
    await Effect.runPromise(store.load());
    let changes = 0;
    const control = geminiReserveControl(store, () => {
      changes += 1;
    });
    await Effect.runPromise(control.set(15));
    expect(changes).toBe(0);
    expect(await Effect.runPromise(control.set(30))).toEqual({ percent: 30 });
    expect(changes).toBe(1);
  });
});
