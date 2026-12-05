import { mkdir, mkdtemp, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Result } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseAttachScreenshot, parseListRecentScreenshots } from "./ipc/screenshot-inputs";
import {
  createScreenshotSource,
  emptyScreenshotSource,
  isInsideFolder,
  isScreenshotName,
  type ScreenshotFolder,
  screenshotFolderFrom,
} from "./screenshot-source";

describe("screenshot source", () => {
  let root = "";
  let folder = "";
  let outside = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "marion-screenshots-"));
    folder = join(root, "Desktop");
    outside = join(root, "Private");
    await mkdir(folder);
    await mkdir(outside);
  });

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  const source = (dedicated = false) =>
    createScreenshotSource(Effect.succeed<ScreenshotFolder>({ path: folder, dedicated }));

  async function picture(directory: string, name: string, minutesAgo: number, bytes = 16): Promise<string> {
    const path = join(directory, name);
    await writeFile(path, Buffer.alloc(bytes, 1));
    const time = new Date(Date.UTC(2026, 10, 28, 12, 0) - minutesAgo * 60_000);
    await utimes(path, time, time);
    return path;
  }

  const readName = (name: string, dedicated = false) => Effect.runPromise(Effect.result(source(dedicated).read(name)));

  it("lists screenshot images newest first and skips other files, links and large files", async () => {
    await picture(folder, "Screenshot 2026-11-28 at 10.00.00.png", 30);
    await picture(folder, "Screen Shot 2026-11-28 at 11.00.00.jpg", 10);
    await picture(folder, "Screenshot 2026-11-28 at 12.00.00.heic", 1);
    await picture(folder, "holiday.png", 0);
    await picture(folder, "Screenshot notes.txt", 0);
    await picture(folder, ".Screenshot hidden.png", 0);
    await picture(folder, "Screenshot empty.png", 0, 0);
    const large = await picture(folder, "Screenshot large.png", 0);
    await truncate(large, 40 * 1024 * 1024 + 1);
    const secret = await picture(outside, "Screenshot secret.png", 0);
    await symlink(secret, join(folder, "Screenshot link.png"));

    const listing = await Effect.runPromise(source().listRecent(60));

    expect(listing.files.map((file) => file.name)).toEqual([
      "Screenshot 2026-11-28 at 12.00.00.heic",
      "Screen Shot 2026-11-28 at 11.00.00.jpg",
      "Screenshot 2026-11-28 at 10.00.00.png",
    ]);
  });

  it("lists every image in a dedicated screenshot folder and keeps the limit", async () => {
    for (let index = 0; index < 5; index += 1) await picture(folder, `Capture ${index}.png`, index);

    const listing = await Effect.runPromise(source(true).listRecent(3));

    expect(listing.files.map((file) => file.name)).toEqual(["Capture 0.png", "Capture 1.png", "Capture 2.png"]);
  });

  it("returns an empty list when the folder does not exist", async () => {
    await rm(folder, { recursive: true });

    const listing = await Effect.runPromise(source().listRecent(3));

    expect(listing.files).toEqual([]);
  });

  it("reads a screenshot inside the folder", async () => {
    await picture(folder, "Screenshot 1.png", 0, 32);

    const result = await readName("Screenshot 1.png");

    expect(Result.isSuccess(result) && result.success.bytes.byteLength).toBe(32);
  });

  it.each([
    ["a parent path", "../Private/Screenshot secret.png"],
    ["a nested path", "sub/Screenshot 1.png"],
    ["an absolute path", "/etc/passwd"],
    ["a Windows separator", "..\\Screenshot secret.png"],
    ["a name that is not a screenshot", "holiday.png"],
    ["a file type that is not an image", "Screenshot notes.txt"],
    ["a missing file", "Screenshot missing.png"],
  ])("refuses %s", async (_case, name) => {
    await picture(folder, "holiday.png", 0);
    await picture(folder, "Screenshot notes.txt", 0);
    await picture(outside, "Screenshot secret.png", 0);
    await mkdir(join(folder, "sub"));
    await picture(join(folder, "sub"), "Screenshot 1.png", 0);

    const result = await readName(name);

    expect(Result.isFailure(result)).toBe(true);
  });

  it("refuses a link to a file outside the folder and a link inside the folder", async () => {
    const secret = await picture(outside, "Screenshot secret.png", 0);
    const inside = await picture(folder, "Screenshot real.png", 0);
    await symlink(secret, join(folder, "Screenshot outside.png"));
    await symlink(inside, join(folder, "Screenshot inside.png"));

    expect(Result.isFailure(await readName("Screenshot outside.png"))).toBe(true);
    expect(Result.isFailure(await readName("Screenshot inside.png"))).toBe(true);
  });

  it("refuses a file larger than 40 MB", async () => {
    const large = await picture(folder, "Screenshot large.png", 0);
    await truncate(large, 40 * 1024 * 1024 + 1);

    expect(Result.isFailure(await readName("Screenshot large.png"))).toBe(true);
  });

  it("follows a linked screenshot folder but checks files against its real path", async () => {
    const linked = join(root, "Linked");
    await symlink(folder, linked);
    await picture(folder, "Screenshot 1.png", 0);
    const linkedSource = createScreenshotSource(Effect.succeed({ path: linked, dedicated: false }));

    const result = await Effect.runPromise(Effect.result(linkedSource.read("Screenshot 1.png")));

    expect(Result.isSuccess(result)).toBe(true);
  });

  it("gives nothing on a computer that is not a Mac", async () => {
    expect(await Effect.runPromise(emptyScreenshotSource.listRecent(3))).toEqual({ folder: null, files: [] });
    expect(
      Result.isFailure(await Effect.runPromise(Effect.result(emptyScreenshotSource.read("Screenshot 1.png")))),
    ).toBe(true);
  });
});

describe("screenshot rules", () => {
  it("finds the folder from the saved macOS location", () => {
    expect(screenshotFolderFrom("", "/Users/owner")).toEqual({ path: "/Users/owner/Desktop", dedicated: false });
    expect(screenshotFolderFrom("~/Desktop\n", "/Users/owner")).toEqual({
      path: "/Users/owner/Desktop",
      dedicated: false,
    });
    expect(screenshotFolderFrom("~/Pictures/Shots\n", "/Users/owner")).toEqual({
      path: "/Users/owner/Pictures/Shots",
      dedicated: true,
    });
  });

  it("never lists the home folder or a protected media library as the screenshots folder", () => {
    const desktop = { path: "/Users/owner/Desktop", dedicated: false };
    for (const saved of ["~", "~/", "~/Music", "~/Movies/Clips", "~/Pictures/Photos Library.photoslibrary"])
      expect(screenshotFolderFrom(saved, "/Users/owner")).toEqual(desktop);
  });

  it("accepts only file names directly in the folder", () => {
    expect(isScreenshotName("Screenshot 2026-11-28 at 10.00.00.png", false)).toBe(true);
    expect(isScreenshotName("../Screenshot.png", false)).toBe(false);
    expect(isScreenshotName("Screenshot\0.png", false)).toBe(false);
    expect(isInsideFolder("/a/Shots", "/a/Shots/Screenshot.png")).toBe(true);
    expect(isInsideFolder("/a/Shots", "/a/Shots/sub/Screenshot.png")).toBe(false);
    expect(isInsideFolder("/a/Shots", "/a/Other/Screenshot.png")).toBe(false);
  });

  it("decodes only a bounded limit and a bare file name from the renderer", () => {
    expect(parseListRecentScreenshots({ limit: 3 })).toEqual({ limit: 3 });
    expect(() => parseListRecentScreenshots({ limit: 61 })).toThrow();
    expect(() => parseListRecentScreenshots({ limit: 1.5 })).toThrow();
    expect(() => parseListRecentScreenshots(null)).toThrow();
    expect(parseAttachScreenshot({ name: "Screenshot 1.png" })).toEqual({ name: "Screenshot 1.png" });
    expect(() => parseAttachScreenshot({ name: "../Screenshot 1.png" })).toThrow();
    expect(() => parseAttachScreenshot({ name: "/etc/passwd" })).toThrow();
    expect(() => parseAttachScreenshot({ name: ".." })).toThrow();
    expect(() => parseAttachScreenshot({ name: "a".repeat(256) })).toThrow();
    expect(() => parseAttachScreenshot({ path: "/tmp/Screenshot 1.png" })).toThrow();
  });
});
