// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { phoneAccessPreferenceStore } from "./phone-access";

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "marion-phone-preference-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("phone access preference", () => {
  it("is on by default in the installed app when nothing is saved", async () => {
    const store = phoneAccessPreferenceStore(join(directory, "settings.json"), true);
    await Effect.runPromise(store.load());
    expect(store.get().enabled).toBe(true);
  });

  it("is off by default in development when nothing is saved", async () => {
    const store = phoneAccessPreferenceStore(join(directory, "settings.json"), false);
    await Effect.runPromise(store.load());
    expect(store.get().enabled).toBe(false);
  });

  it("keeps a saved off choice even when the default is on", async () => {
    const path = join(directory, "settings.json");
    await writeFile(path, JSON.stringify({ version: 1, enabled: false }));
    const store = phoneAccessPreferenceStore(path, true);
    await Effect.runPromise(store.load());
    expect(store.get().enabled).toBe(false);
  });
});
