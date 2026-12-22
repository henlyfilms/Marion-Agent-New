import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDynamicRecord, isNumber } from "@marion/contracts/runtime-values";
import { teeLogLines } from "@marion/logging";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PreferenceStore, readPreferenceFile } from "./preference-file";

let directory = "";
let path = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "marion-preference-file-"));
  path = join(directory, "size.json");
});

afterEach(() => rm(directory, { recursive: true, force: true }));

async function open(): Promise<PreferenceStore<{ size: number }>> {
  const store = new PreferenceStore({
    path,
    defaultValue: { size: 1 },
    decode: (parsed) => (isDynamicRecord(parsed) && isNumber(parsed.size) ? { size: parsed.size } : null),
  });
  await Effect.runPromise(store.load());
  return store;
}

describe("a settings file that cannot be read", () => {
  it.each([
    ["cut off", '{"version":1,"size":'],
    ["zero-filled", "\0".repeat(64)],
    ["of another shape", '{"version":1,"size":"large"}'],
  ])("keeps a private copy of a file %s, and the next save does not change the copy", async (_name, contents) => {
    await writeFile(path, contents, { mode: 0o600 });
    const store = await open();
    expect(store.get()).toEqual({ size: 1 });
    await Effect.runPromise(store.set({ size: 3 }));
    expect(await readFile(`${path}.unreadable`, "utf8")).toBe(contents);
    expect((await stat(`${path}.unreadable`)).mode & 0o777).toBe(0o600);
    expect((await open()).get()).toEqual({ size: 3 });
  });

  it("logs a warning with the file name and none of its text", async () => {
    await writeFile(path, "canary-text {");
    const lines: string[] = [];
    const stopLines = teeLogLines(["preference-file"], (line) => lines.push(line));
    await open();
    stopLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("size.json");
    expect(lines[0]).not.toContain("canary");
  });

  it("still starts with the defaults when the copy fails", async () => {
    await writeFile(path, "{");
    await mkdir(`${path}.unreadable`);
    await chmod(`${path}.unreadable`, 0o500);
    expect((await open()).get()).toEqual({ size: 1 });
  });

  it("keeps no copy of a good or a missing file", async () => {
    expect((await open()).get()).toEqual({ size: 1 });
    await writeFile(path, '{"version":1,"size":2}');
    expect((await open()).get()).toEqual({ size: 2 });
    expect(await readdir(directory)).toEqual(["size.json"]);
  });

  it("keeps a copy for a store that reads the file itself, and still reports the failure", async () => {
    await writeFile(path, "not json");
    const failure = await Effect.runPromise(Effect.flip(readPreferenceFile(path, (parsed) => parsed)));
    expect(failure.cause).toBeInstanceOf(SyntaxError);
    expect(await readFile(`${path}.unreadable`, "utf8")).toBe("not json");
  });
});
