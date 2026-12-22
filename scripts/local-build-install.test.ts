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
import {
  type AppInstall,
  installApp,
  QUIT_WAIT_MS,
  readAppRunning,
  readQuitRequest,
  releaseNotesStep,
} from "./local-build-install";

let root = "";
let swap: AppInstall;
let running = false;
let events: string[] = [];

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
    copy: (from, to) => {
      events.push(running ? "copy while it runs" : "copy");
      cpSync(from, to, { recursive: true });
    },
    isRunning: () => running,
    requestQuit: () => {
      events.push("quit");
      running = false;
      return null;
    },
    open: () => {
      events.push(`open ${version(swap.installedApp)}`);
      running = true;
    },
    quitWaitMs: 20,
  };
  running = true;
  events = [];
  writeApp(swap.builtApp, "new");
  writeApp(swap.installedApp, "old");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the swap of the installed app", () => {
  it("copies while the old app runs, then quits it, swaps and opens the new one", async () => {
    expect(await installApp(swap)).toEqual({ trashed: true });
    expect(events).toEqual(["copy while it runs", "quit", "open new"]);
    expect(version(swap.installedApp)).toBe("new");
    expect(version(swap.trashedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
  });

  it("installs when no app is there, and removes a copy that an earlier run left", async () => {
    rmSync(swap.installedApp, { recursive: true });
    writeApp(swap.stagedApp, "leftover");
    writeFileSync(join(swap.stagedApp, "stale"), "");
    const isRunning = () => {
      throw new Error("There is no application with this id.");
    };
    expect(await installApp({ ...swap, isRunning })).toEqual({ trashed: false });
    expect(events).toEqual(["copy while it runs", "open new"]);
    expect(existsSync(join(swap.installedApp, "stale"))).toBe(false);
    expect(readdirSync(join(root, "Trash"))).toEqual([]);
  });

  it("does not quit or change the old app when the copy fails", async () => {
    const copy = (_from: string, to: string) => {
      writeApp(to, "half");
      throw new Error("The disk is full.");
    };
    await expect(installApp({ ...swap, copy })).rejects.toThrow("The disk is full.");
    expect(events).toEqual([]);
    expect(running).toBe(true);
    expect(version(swap.installedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
  });

  it("says that the new version is installed when only the start of it fails", async () => {
    const open = () => {
      throw new Error("The open command failed.");
    };
    await expect(installApp({ ...swap, open })).rejects.toThrow("The new version is installed, but it did not open.");
    expect(version(swap.installedApp)).toBe("new");
  });

  it("moves the old app back and opens it when the new one cannot take its place", async () => {
    const rename = (from: string, to: string) => {
      if (from === swap.stagedApp) throw new Error("The rename failed.");
      renameSync(from, to);
    };
    await expect(installApp({ ...swap, rename })).rejects.toThrow("The rename failed.");
    expect(events).toEqual(["copy while it runs", "quit", "open old"]);
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
    expect(readdirSync(join(root, "Trash"))).toEqual([]);
  });

  it("opens the old app again when it cannot go to the Trash, but only if it was running", async () => {
    const trashedApp = join(root, "No Trash", "App 1.app");
    await expect(installApp({ ...swap, trashedApp })).rejects.toThrow("ENOENT");
    expect(events).toEqual(["copy while it runs", "quit", "open old"]);
    running = false;
    events = [];
    await expect(installApp({ ...swap, trashedApp })).rejects.toThrow("ENOENT");
    expect(events).toEqual(["copy"]);
    expect(version(swap.installedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
  });

  it("says where the old app is when it cannot move back", async () => {
    const rename = (from: string, to: string) => {
      if (to === swap.installedApp) throw new Error("The folder is locked.");
      renameSync(from, to);
    };
    await expect(installApp({ ...swap, rename })).rejects.toThrow(swap.trashedApp);
    expect(version(swap.trashedApp)).toBe("old");
  });

  it("changes nothing when it cannot tell whether the app runs", async () => {
    const isRunning = () => readAppRunning({ status: 1, stdout: "", stderr: "Not authorized. (-1743)\n" });
    await expect(installApp({ ...swap, isRunning })).rejects.toThrow("Not authorized. (-1743)");
    expect(events).toEqual([]);
    expect(version(swap.installedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
  });

  it("goes on when one check fails while the app quits", async () => {
    let checks = 0;
    const isRunning = () => {
      checks += 1;
      if (checks === 3) throw new Error("The connection is invalid.");
      return running;
    };
    expect(await installApp({ ...swap, isRunning, quitWaitMs: 5_000 })).toEqual({ trashed: true });
    expect(events).toEqual(["copy while it runs", "quit", "open new"]);
  });

  it("keeps the old app when it does not quit, and gives the reason", async () => {
    const requestQuit = () => readQuitRequest({ status: 1, stdout: "", stderr: "User canceled. (-128)" });
    await expect(installApp({ ...swap, requestQuit })).rejects.toThrow("User canceled. (-128)");
    expect(events).toEqual(["copy while it runs"]);
    expect(version(swap.installedApp)).toBe("old");
    expect(readdirSync(join(root, "Applications"))).toEqual(["App.app"]);
  });
});

describe("the local install", () => {
  it("reads only true and false as an answer about the running app", () => {
    expect(readAppRunning({ status: 0, stdout: "true\n", stderr: "" })).toBe(true);
    expect(readAppRunning({ status: 0, stdout: "false\n", stderr: "" })).toBe(false);
    expect(() => readAppRunning({ status: 0, stdout: "", stderr: "" })).toThrow("osascript could not tell");
    expect(() =>
      readAppRunning({ status: null, stdout: "", stderr: "", error: new Error("spawn osascript ENOENT") }),
    ).toThrow("ENOENT");
  });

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
