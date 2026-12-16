import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, expect, test } from "vitest";
import { ModelDefaultsPreferenceStore } from "./model-defaults-preference-store";

const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function storeInNewFolder() {
  const folder = await mkdtemp(join(tmpdir(), "marion-model-defaults-"));
  folders.push(folder);
  const path = join(folder, "defaults.json");
  return { path, store: new ModelDefaultsPreferenceStore(path) };
}

test("a save of the current value writes nothing and tells no listener", async () => {
  const { path, store } = await storeInNewFolder();
  await Effect.runPromise(store.update({ provider: "claude" }));
  const written = await stat(path, { bigint: true });
  const heard: string[] = [];
  store.subscribe((defaults) => heard.push(defaults.provider));

  const defaults = await Effect.runPromise(store.update({ provider: "claude" }));

  expect(defaults.provider).toBe("claude");
  expect((await stat(path, { bigint: true })).ino).toBe(written.ino);
  expect(heard).toEqual([]);
});

test("a change and the change back both apply when they overlap", async () => {
  const { path, store } = await storeInNewFolder();
  await Effect.runPromise(store.update({ provider: "claude" }));
  const heard: string[] = [];
  store.subscribe((defaults) => heard.push(defaults.provider));

  await Promise.all([
    Effect.runPromise(store.update({ provider: "antigravity" })),
    Effect.runPromise(store.update({ provider: "claude" })),
  ]);

  expect(store.get().provider).toBe("claude");
  expect(JSON.parse(await readFile(path, "utf8")).provider).toBe("claude");
  expect(heard).toHaveLength(2);
});
