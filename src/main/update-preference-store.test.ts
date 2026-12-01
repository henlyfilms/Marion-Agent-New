import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { parseUpdatePreference } from "./ipc/app-inputs";
import { readUpdatePreference, UPDATE_PREFERENCE_FILE, writeUpdatePreference } from "./update-preference-store";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "marion-update-pref-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("update-preference-store", () => {
  it("defaults autoUpdateProviders to false when missing and persists changes", async () => {
    const dir = await makeTempDir();
    const path = join(dir, UPDATE_PREFERENCE_FILE);

    const initial = await Effect.runPromise(readUpdatePreference(path));
    expect(initial).toEqual({
      autoDownload: true,
      allowRemoteUpdates: true,
      autoInstall: false,
      autoUpdateProviders: false,
    });

    const enabled = await Effect.runPromise(writeUpdatePreference(path, { autoUpdateProviders: true }));
    expect(enabled.autoUpdateProviders).toBe(true);
    expect(await Effect.runPromise(readUpdatePreference(path))).toEqual(enabled);

    const disabled = await Effect.runPromise(writeUpdatePreference(path, { autoUpdateProviders: false }));
    expect(disabled.autoUpdateProviders).toBe(false);
    expect(await Effect.runPromise(readUpdatePreference(path))).toEqual(disabled);
  });

  it("reads legacy v1 preference files without autoUpdateProviders cleanly", async () => {
    const dir = await makeTempDir();
    const path = join(dir, UPDATE_PREFERENCE_FILE);
    await writeFile(
      path,
      JSON.stringify({ version: 1, autoDownload: false, allowRemoteUpdates: false, autoInstall: true }),
      "utf8",
    );

    expect(await Effect.runPromise(readUpdatePreference(path))).toEqual({
      autoDownload: false,
      allowRemoteUpdates: false,
      autoInstall: true,
      autoUpdateProviders: false,
    });
  });

  it("validates autoUpdateProviders in IPC update preference inputs", () => {
    expect(parseUpdatePreference({ autoUpdateProviders: true })).toEqual({ autoUpdateProviders: true });
    expect(() => parseUpdatePreference({ autoUpdateProviders: "yes" })).toThrow();
  });
});
