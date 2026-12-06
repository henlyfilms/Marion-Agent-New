import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { isProtectedHomePath } from "./protected-home-paths";
import { measureTree } from "./storage-usage";

const home = "/Users/owner";
const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

describe("isProtectedHomePath", () => {
  it("guards the home folder and the TCC media and mail libraries", () => {
    for (const path of [
      home,
      `${home}/`,
      `${home}/Pictures/Photos Library.photoslibrary`,
      `${home}/Pictures/Photos Library.photoslibrary/database`,
      `${home}/Music`,
      `${home}/Music/Music/Media`,
      `${home}/Movies`,
      `${home}/Library/Mail`,
      `${home}/Library/Messages/chat.db`,
      "/Volumes/Backup/Old.photoslibrary",
    ])
      expect(isProtectedHomePath(path, home)).toBe(true);
  });

  it("allows ordinary workspaces and app folders", () => {
    for (const path of [
      `${home}/Projects/site`,
      `${home}/Pictures/Screenshots`,
      `${home}/Musician`,
      `${home}/Library/Application Support/Marion Agent Next`,
      "/tmp/work",
    ])
      expect(isProtectedHomePath(path, home)).toBe(false);
  });
});

describe("measureTree", () => {
  it("never walks a home folder or a protected library inside a workspace", async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), "marion-protected-home-"));
    folders.push(fakeHome);
    const workspace = join(fakeHome, "Projects", "site");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "index.html"), "12345");
    const library = join(workspace, "Album.photoslibrary");
    await mkdir(library);
    await writeFile(join(library, "photo.heic"), "x".repeat(1_000));
    await mkdir(join(fakeHome, "Music"));
    await writeFile(join(fakeHome, "Music", "song.m4a"), "x".repeat(1_000));

    const homeSize = await Effect.runPromise(measureTree(fakeHome, undefined, fakeHome));
    expect(homeSize).toEqual({ bytes: 0, complete: false });

    const musicSize = await Effect.runPromise(measureTree(join(fakeHome, "Music"), undefined, fakeHome));
    expect(musicSize).toEqual({ bytes: 0, complete: false });

    const workspaceSize = await Effect.runPromise(measureTree(workspace, undefined, fakeHome));
    expect(workspaceSize).toEqual({ bytes: 5, complete: false });
  });
});
