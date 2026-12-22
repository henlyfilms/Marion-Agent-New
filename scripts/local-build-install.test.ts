import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AppSwap, QUIT_WAIT_MS, releaseNotesStep, swapInstalledApp } from "./local-build-install";

let root = "";
let swap: AppSwap;

function writeApp(path: string, version: string): void {
  mkdirSync(join(path, "Contents"), { recursive: true });
  writeFileSync(join(path, "Contents", "version"), version);
}

const version = (path: string) => readFileSync(join(path, "Contents", "version"), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "marion-app-swap-"));
  for (const name of ["dist", "Applications", "Trash"]) mkdirSync(join(root, name));
  swap = {
    builtApp: join(root, "dist", "App.app"),
    installedApp: join(root, "Applications", "App.app"),
    stagedApp: join(root, "Applications", ".App.app.installing"),
    trashedApp: join(root, "Trash", "App 1.app"),
    copy: (from, to) => cpSync(from, to, { recursive: true }),
  };
  writeApp(swap.builtApp, "new");
  writeApp(swap.installedApp, "old");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the swap of the installed app", () => {
  it("puts the new app in place and the old app in the Trash", () => {
    expect(swapInstalledApp(swap)).toEqual({ trashed: true });
    expect(version(swap.installedApp)).toBe("new");
    expect(version(swap.trashedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
  });

  it("installs when no app is there, and removes a copy that an earlier run left", () => {
    rmSync(swap.installedApp, { recursive: true });
    writeApp(swap.stagedApp, "leftover");
    writeFileSync(join(swap.stagedApp, "stale"), "");
    expect(swapInstalledApp(swap)).toEqual({ trashed: false });
    expect(version(swap.installedApp)).toBe("new");
    expect(existsSync(join(swap.installedApp, "stale"))).toBe(false);
    expect(readdirSync(join(root, "Trash"))).toEqual([]);
  });

  it("does not touch the old app when the copy fails", () => {
    const copy = (_from: string, to: string) => {
      writeApp(to, "half");
      throw new Error("The disk is full.");
    };
    expect(() => swapInstalledApp({ ...swap, copy })).toThrow("The disk is full.");
    expect(version(swap.installedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
    expect(readdirSync(join(root, "Trash"))).toEqual([]);
  });

  it("moves the old app back when the new one cannot take its place", () => {
    const rename = (from: string, to: string) => {
      if (from === swap.stagedApp) throw new Error("The rename failed.");
      renameSync(from, to);
    };
    expect(() => swapInstalledApp({ ...swap, rename })).toThrow("The rename failed.");
    expect(version(swap.installedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
    expect(readdirSync(join(root, "Trash"))).toEqual([]);
  });

  it("keeps the old app in place when it cannot go to the Trash", () => {
    const trashedApp = join(root, "No Trash", "App 1.app");
    expect(() => swapInstalledApp({ ...swap, trashedApp })).toThrow("ENOENT");
    expect(version(swap.installedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
  });

  it("says where the old app is when it cannot move back", () => {
    const rename = (from: string, to: string) => {
      if (to === swap.installedApp) throw new Error("The folder is locked.");
      renameSync(from, to);
    };
    expect(() => swapInstalledApp({ ...swap, rename })).toThrow(swap.trashedApp);
    expect(version(swap.trashedApp)).toBe("old");
  });
});

describe("the local install", () => {
  it("waits longer for the app to quit than the app gives itself", () => {
    const source = readFileSync(resolve(import.meta.dirname, "../src/main/index.ts"), "utf8");
    const deadline = /const SHUTDOWN_DEADLINE_MS = ([\d_]+);/u.exec(source)?.[1]?.replaceAll("_", "");
    expect(QUIT_WAIT_MS).toBeGreaterThan(Number(deadline));
  });

  it("stops when notes wait for a version that already has a section", () => {
    const changelog = "## [Unreleased]\n\n## [1.2.0] - 2026-01-01\n";
    expect(() => releaseNotesStep("1.2.0", ["README.md", "late-fix.md"], changelog)).toThrow("late-fix.md");
    expect(releaseNotesStep("1.2.0", ["README.md"], changelog)).toBe("sync");
    expect(releaseNotesStep("1.3.0", ["README.md", "late-fix.md"], changelog)).toBe("prepare");
    expect(() => releaseNotesStep("1.3.0", ["README.md"], changelog)).toThrow("Write the release notes for 1.3.0");
  });
});
