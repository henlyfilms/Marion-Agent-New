// @vitest-environment node

import { describe, expect, it } from "vitest";
import { decodeRecentScreenshotList } from "./screenshot-decoding";

const SHOT = {
  name: "Screenshot 2026-11-28 at 10.00.00.png",
  modifiedAt: 1_795_000_000_000,
  size: 480_000,
  thumbnailUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
};

describe("decodeRecentScreenshotList", () => {
  it("keeps a valid list", () => {
    const list = { available: true, folderName: "Screenshots", screenshots: [SHOT, { ...SHOT, thumbnailUrl: null }] };
    expect(decodeRecentScreenshotList(list)).toEqual(list);
  });

  it("drops fields that main does not send", () => {
    const list = decodeRecentScreenshotList({
      available: true,
      folderName: "Desktop",
      screenshots: [{ ...SHOT, path: "/Users/owner/Desktop/Screenshot.png" }],
    });
    expect(list.screenshots[0]).toEqual(SHOT);
  });

  it.each([
    ["a file URL thumbnail", { ...SHOT, thumbnailUrl: "file:///Users/owner/Desktop/Screenshot.png" }],
    ["an HTML data URL", { ...SHOT, thumbnailUrl: "data:text/html;base64,PHNjcmlwdD4=" }],
    ["an SVG data URL", { ...SHOT, thumbnailUrl: "data:image/svg+xml;base64,PHN2Zz4=" }],
    ["a thumbnail with markup", { ...SHOT, thumbnailUrl: "data:image/png;base64,<script>" }],
    ["a path in the name", { ...SHOT, name: "../Private/Screenshot.png" }],
    ["an empty name", { ...SHOT, name: "" }],
    ["a size above 40 MB", { ...SHOT, size: 40 * 1024 * 1024 + 1 }],
    ["a time that is not a number", { ...SHOT, modifiedAt: "today" }],
  ])("refuses %s", (_case, screenshot) => {
    expect(() =>
      decodeRecentScreenshotList({ available: true, folderName: "Desktop", screenshots: [screenshot] }),
    ).toThrow();
  });

  it("refuses more than 60 screenshots", () => {
    expect(() =>
      decodeRecentScreenshotList({
        available: true,
        folderName: "Desktop",
        screenshots: Array.from({ length: 61 }, () => SHOT),
      }),
    ).toThrow();
  });
});
