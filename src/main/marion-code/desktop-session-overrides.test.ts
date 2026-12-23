import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DesktopSessionOverrides } from "./desktop-session-overrides";

const FIRST = "claude:00000000-0000-4000-8000-000000000001";
const SECOND = "codex:00000000-0000-4000-8000-000000000002";

let folder = "";
let path = "";
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "marion-overrides-"));
  path = join(folder, "data", "overrides.json");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe("changes that only Marion sees", () => {
  it("keeps each change after a restart in a file that only the owner can read", async () => {
    const overrides = new DesktopSessionOverrides(path);
    await overrides.load();
    await Promise.all([
      overrides.update({ id: FIRST, title: " New name " }),
      overrides.update({ id: FIRST, archived: false }),
      overrides.update({ id: SECOND, hidden: true }),
    ]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const restarted = new DesktopSessionOverrides(path);
    await restarted.load();
    expect(restarted.of(FIRST)).toEqual({ title: "New name", archived: false });
    expect(restarted.of(SECOND)).toEqual({ hidden: true });
    await restarted.update({ id: SECOND, hidden: false });
    expect(restarted.of(SECOND)).toBeUndefined();
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ [FIRST]: { title: "New name", archived: false } });
  });

  it("goes back to the old value when the file cannot be saved", async () => {
    await writeFile(join(folder, "data"), "a file, not a folder");
    const overrides = new DesktopSessionOverrides(path);
    await expect(overrides.update({ id: FIRST, hidden: true })).rejects.toThrow();
    expect(overrides.of(FIRST)).toBeUndefined();
  });

  it("keeps a damaged file apart, so the next change does not write over it", async () => {
    await mkdir(join(folder, "data"));
    await writeFile(path, '{"half');
    const overrides = new DesktopSessionOverrides(path);
    await overrides.load();
    await overrides.update({ id: FIRST, hidden: true });
    const [kept] = (await readdir(join(folder, "data"))).filter((name) => name.includes(".damaged-"));
    expect(await readFile(join(folder, "data", kept ?? ""), "utf8")).toBe('{"half');
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ [FIRST]: { hidden: true } });
  });

  it("does not write over a file that it could not read", async () => {
    await mkdir(join(folder, "data"));
    await writeFile(path, JSON.stringify({ [FIRST]: { title: "My name" } }));
    await chmod(path, 0o000);
    const overrides = new DesktopSessionOverrides(path);
    await overrides.load();
    await expect(overrides.update({ id: SECOND, hidden: true })).rejects.toThrow();
    await chmod(path, 0o600);
    await overrides.update({ id: SECOND, hidden: true });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      [FIRST]: { title: "My name" },
      [SECOND]: { hidden: true },
    });
  });
});
