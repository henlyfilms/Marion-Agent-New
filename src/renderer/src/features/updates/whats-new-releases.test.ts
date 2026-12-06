import { summarizeWhatsNew, type WhatsNewRelease } from "@marion/ui/features/updates/whats-new";
import { describe, expect, it } from "vitest";
import packageJson from "../../../../../package.json";
import {
  compareReleaseVersions,
  releaseVersion,
  selectWhatsNewReleases,
  shippedWhatsNewReleases,
} from "./whats-new-history";
import { whatsNewReleasesSchema } from "./whats-new-releases";
import releasesJson from "./whats-new-releases.json";

const releases: readonly WhatsNewRelease[] = whatsNewReleasesSchema.parse(releasesJson);

function newestRelease(): WhatsNewRelease {
  const newest = [...releases].sort((a, b) => compareReleaseVersions(b.version, a.version))[0];
  if (!newest) throw new Error("whats-new-releases.json has no releases.");
  return newest;
}

describe("What's new release notes", () => {
  it("resolves non-empty notes for the package.json version", () => {
    const version = releaseVersion(packageJson.version);
    expect(version).not.toBeNull();
    const selected = selectWhatsNewReleases(releases, version ?? "", null);
    expect(selected.map((release) => release.version)).toEqual([packageJson.version]);
    const summary = summarizeWhatsNew(selected);
    expect(summary.groups.length + summary.notices.length).toBeGreaterThan(0);
  });

  it("shows the newest shipped notes when the release workflow bumps the patch past the last entry", () => {
    const newest = newestRelease();
    const [major, minor, patch] = newest.version.split(".").map(Number);
    const bumped = `${major}.${minor}.${(patch ?? 0) + 1}`;
    const selected = selectWhatsNewReleases(releases, bumped, null);
    expect(selected.map((release) => release.version)).toEqual([newest.version]);
    expect(summarizeWhatsNew(selected).groups.length).toBeGreaterThan(0);
  });

  it("never shows notes of a version newer than the installed one", () => {
    const oldest = [...releases].sort((a, b) => compareReleaseVersions(a.version, b.version))[0];
    if (!oldest) throw new Error("whats-new-releases.json has no releases.");
    expect(selectWhatsNewReleases(releases, oldest.version, null).map((release) => release.version)).toEqual([
      oldest.version,
    ]);
    expect(selectWhatsNewReleases(releases, "0.0.1", null)).toEqual([]);
  });

  it("shows every shipped release, newest first, in the full changelog", () => {
    const newest = newestRelease();
    const shipped = shippedWhatsNewReleases(releases, newest.version);
    expect(shipped).toHaveLength(releases.length);
    expect(shipped[0]?.version).toBe(newest.version);
    for (let index = 1; index < shipped.length; index++) {
      expect(compareReleaseVersions(shipped[index - 1]?.version ?? "", shipped[index]?.version ?? "")).toBeGreaterThan(
        0,
      );
    }
    expect(shippedWhatsNewReleases(releases, "0.0.1")).toEqual([]);
  });

  it("lists a release at or after the package.json version", () => {
    expect(compareReleaseVersions(newestRelease().version, packageJson.version)).toBeGreaterThanOrEqual(0);
  });

  it("shows non-empty notes when the newest release follows the one before it", () => {
    const newest = newestRelease();
    const previous = [...releases]
      .filter((release) => compareReleaseVersions(release.version, newest.version) < 0)
      .sort((a, b) => compareReleaseVersions(b.version, a.version))[0];
    const selected = selectWhatsNewReleases(releases, newest.version, previous?.version ?? null);
    expect(selected[0]?.version).toBe(newest.version);
    expect(summarizeWhatsNew(selected).groups.length).toBeGreaterThan(0);
  });

  it("has a valid version, a date and at least one non-empty note in every release", () => {
    const versions = new Set<string>();
    for (const release of releases) {
      expect(releaseVersion(release.version)).toBe(release.version);
      expect(versions.has(release.version)).toBe(false);
      versions.add(release.version);
      expect(release.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const items = [...release.notices, ...release.groups.flatMap((group) => group.items)];
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) expect(item.trim()).not.toBe("");
    }
  });
});
