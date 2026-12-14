import { describe, expect, it } from "vitest";
import { releaseFromChangelog } from "./sync-whats-new";

const CHANGELOG = `# Changelog

## [Unreleased]

## [1.2.3] - 2026-12-13

### Added

- A \`Send anyway\` button on the memory strip. It lets waiting work
  start now.

### Removed

- The old light bulb button.

### Fixed

- **Sign in again after you upgrade.** Before, the token expired.

## [1.2.2] - 2026-12-01

### Fixed

- An older fix.
`;

describe("releaseFromChangelog", () => {
  it("turns one changelog section into a What's New release", () => {
    expect(releaseFromChangelog(CHANGELOG, "1.2.3")).toEqual({
      version: "1.2.3",
      date: "2026-12-13",
      notices: ["Sign in again after you upgrade."],
      groups: [
        { type: "added", items: ["A Send anyway button on the memory strip. It lets waiting work start now."] },
        { type: "changed", items: ["The old light bulb button."] },
        { type: "fixed", items: ["Sign in again after you upgrade. Before, the token expired."] },
      ],
    });
  });

  it("refuses a version the changelog does not have", () => {
    expect(() => releaseFromChangelog(CHANGELOG, "9.9.9")).toThrow("no section for 9.9.9");
  });
});
