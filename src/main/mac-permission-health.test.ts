import { describe, expect, it } from "vitest";
import {
  askMacPermission,
  askScreenRecording,
  checkMacPermissionHealth,
  type FsProbe,
  fsProbeFromError,
  type JxaRequest,
  MAC_HEALTH_BUNDLE_IDS,
  type MacHealthProbes,
  parseJxaAnswer,
  TCC_DATABASE_PATH,
  type VolumeEntry,
  verdictFromAutomation,
} from "./mac-permission-health";

interface FakeMac {
  fsProbes?: Record<string, FsProbe>;
  volumes?: VolumeEntry[] | null;
  preflight?: Record<string, number>;
  apps?: Record<string, { installed: boolean; running: boolean; code: number | null; version?: string }>;
  jxaFails?: boolean;
  screen?: string[];
  launchFails?: boolean;
}

function fakeProbes(mac: FakeMac) {
  const listed: string[] = [];
  const waited: { path: string; deadlineMs: number }[] = [];
  const jxa: JxaRequest[] = [];
  const asked: string[] = [];
  const launched: string[] = [];
  const quit: string[] = [];
  const screen = [...(mac.screen ?? ["not-determined"])];
  const probes: MacHealthProbes = {
    platform: "darwin",
    home: "/Users/owner",
    now: () => new Date("2026-12-15T10:00:00.000Z"),
    openForRead: async (path) => mac.fsProbes?.[path] ?? "not-permitted",
    listFolder: async (path, deadlineMs) => {
      listed.push(path);
      if (deadlineMs !== undefined) waited.push({ path, deadlineMs });
      return mac.fsProbes?.[path] ?? "ok";
    },
    listVolumes: async () => (mac.volumes === undefined ? [] : mac.volumes),
    runJxa: async (request) => {
      jxa.push(request);
      if (mac.jxaFails) throw new Error("osascript failed");
      return JSON.stringify({
        preflight: request.services ? (mac.preflight ?? {}) : null,
        apps: request.apps.map((app) => {
          const known = mac.apps?.[app.bundleId] ?? { installed: true, running: false, code: null };
          const found =
            launched.includes(app.bundleId) && !quit.includes(app.bundleId)
              ? { ...known, running: true, code: 0 }
              : known;
          return {
            bundleId: app.bundleId,
            installed: found.installed,
            running: found.running,
            code: found.code,
            name: found.code === 0 && app.query ? "App" : null,
            version: found.code === 0 && app.query ? (found.version ?? null) : null,
            eventError: null,
          };
        }),
      });
    },
    accessibilityTrusted: (askIfNeeded) => {
      if (askIfNeeded) asked.push("accessibility");
      return false;
    },
    screenStatus: () => (screen.length > 1 ? (screen.shift() ?? null) : (screen[0] ?? null)),
    requestScreen: async () => {
      asked.push("screen-recording");
    },
    launchHidden: async (bundleId) => {
      if (mac.launchFails) throw new Error("open failed");
      launched.push(bundleId);
    },
    quitIfHidden: async (bundleId) => {
      quit.push(bundleId);
    },
    sleep: async () => {},
  };
  return { probes, listed, jxa, asked, waited, launched, quit };
}

const TCC_DB = `/Users/owner/${TCC_DATABASE_PATH}`;

describe("macOS permission health", () => {
  it("tests folders and volumes for real when Full Disk Access is on", async () => {
    const { probes, listed } = fakeProbes({
      fsProbes: { [TCC_DB]: "ok", "/Volumes/SSK SSD": "not-permitted" },
      volumes: [
        { name: "Lexar", path: "/Volumes/Lexar", boot: false },
        { name: "Macintosh HD", path: "/Volumes/Macintosh HD", boot: true },
        { name: "SSK SSD", path: "/Volumes/SSK SSD", boot: false },
      ],
      preflight: { desktop: 1, documents: 2, downloads: 1, removable: 2 },
    });
    const health = await checkMacPermissionHealth(probes);
    const byCapability = new Map(health.checks.map((check) => [check.capability, check]));
    expect(byCapability.get("full-disk-access")).toMatchObject({ state: "granted", reason: "probe-ok" });
    expect(byCapability.get("files-and-folders")?.state).toBe("granted");
    expect(byCapability.get("removable-volumes")).toMatchObject({
      state: "denied",
      details: [
        { name: "Lexar", state: "granted", reason: "probe-ok" },
        { name: "SSK SSD", state: "denied", reason: "probe-not-permitted" },
      ],
    });
    expect(listed).not.toContain("/Volumes/Macintosh HD");
    expect(health.checkedAt).toBe("2026-12-15T10:00:00.000Z");
  });

  it("never lists a protected folder that macOS has not allowed when Full Disk Access is off", async () => {
    const { probes, listed } = fakeProbes({
      fsProbes: { [TCC_DB]: "not-permitted" },
      volumes: [{ name: "Lexar", path: "/Volumes/Lexar", boot: false }],
      preflight: { desktop: 0, documents: 1, downloads: 2, removable: 2 },
    });
    const health = await checkMacPermissionHealth(probes);
    const folders = health.checks.find((check) => check.capability === "files-and-folders");
    expect(listed).toEqual(["/Users/owner/Desktop"]);
    expect(folders?.details).toEqual([
      { name: "desktop", state: "granted", reason: "probe-ok" },
      { name: "documents", state: "denied", reason: "macos-reports-denied" },
      { name: "downloads", state: "not-asked", reason: "macos-not-asked" },
    ]);
    expect(folders?.state).toBe("denied");
    expect(health.checks.find((check) => check.capability === "full-disk-access")).toMatchObject({
      state: "denied",
      reason: "probe-not-permitted",
    });
    expect(health.checks.find((check) => check.capability === "removable-volumes")).toMatchObject({
      state: "not-asked",
      details: [{ name: "Lexar", state: "not-asked", reason: "macos-not-asked" }],
    });
  });

  it("says so when no external volume is connected", async () => {
    const { probes } = fakeProbes({ fsProbes: { [TCC_DB]: "ok" }, volumes: [] });
    const health = await checkMacPermissionHealth(probes);
    expect(health.checks.find((check) => check.capability === "removable-volumes")).toMatchObject({
      state: "not-tested",
      reason: "no-volumes",
      details: [],
    });
    const blocked = fakeProbes({
      fsProbes: { [TCC_DB]: "not-permitted" },
      volumes: [],
      preflight: { desktop: 0, documents: 0, downloads: 0, removable: 1 },
    });
    const blockedHealth = await checkMacPermissionHealth(blocked.probes);
    expect(blockedHealth.checks.find((check) => check.capability === "removable-volumes")).toMatchObject({
      state: "denied",
      reason: "macos-reports-denied",
    });
  });

  it("checks Automation without a prompt and queries DaVinci Resolve only when access is on", async () => {
    const { probes, jxa } = fakeProbes({
      apps: {
        [MAC_HEALTH_BUNDLE_IDS.finder]: { installed: true, running: true, code: 0 },
        [MAC_HEALTH_BUNDLE_IDS.terminal]: { installed: true, running: true, code: -1744 },
        [MAC_HEALTH_BUNDLE_IDS.mail]: { installed: true, running: true, code: -1743 },
        [MAC_HEALTH_BUNDLE_IDS["davinci-resolve"]]: { installed: true, running: true, code: 0, version: "21.1.1" },
        [MAC_HEALTH_BUNDLE_IDS.notes]: { installed: false, running: false, code: null },
      },
    });
    const health = await checkMacPermissionHealth(probes);
    const app = (name: string) => health.checks.find((check) => check.app === name);
    expect(jxa).toHaveLength(2);
    expect(jxa.every((request) => request.ask === false)).toBe(true);
    expect(app("finder")).toMatchObject({ state: "granted", reason: "probe-ok" });
    expect(app("terminal")).toMatchObject({ state: "not-asked", reason: "macos-not-asked" });
    expect(app("mail")).toMatchObject({ state: "denied", reason: "macos-reports-denied" });
    expect(app("notes")).toMatchObject({ state: "not-installed" });
    expect(app("system-events")).toMatchObject({ state: "not-running", reason: "app-not-running" });
    expect(app("davinci-resolve")).toMatchObject({
      state: "granted",
      reason: "apple-event-ok",
      appVersion: "21.1.1",
    });
  });

  it("shows an honest failed state when the probe script fails", async () => {
    const { probes } = fakeProbes({ jxaFails: true, fsProbes: { [TCC_DB]: "timeout" } });
    const health = await checkMacPermissionHealth(probes);
    expect(health.checks.find((check) => check.capability === "full-disk-access")).toMatchObject({
      state: "failed",
      reason: "probe-timeout",
    });
    for (const check of health.checks.filter((entry) => entry.capability === "automation")) {
      expect(check).toMatchObject({ state: "failed", reason: "probe-error" });
    }
    expect(health.checks.find((check) => check.capability === "files-and-folders")?.state).toBe("failed");
  });

  it("keeps the Automation results when the folder check crashes", async () => {
    const { probes } = fakeProbes({ fsProbes: { [TCC_DB]: "not-permitted" } });
    const health = await checkMacPermissionHealth({
      ...probes,
      runJxa: (request, deadlineMs) =>
        request.services === null ? probes.runJxa(request, deadlineMs) : Promise.reject(new Error("crashed")),
    });
    expect(health.checks.find((check) => check.capability === "files-and-folders")?.state).toBe("failed");
    const automation = health.checks.filter((check) => check.capability === "automation");
    expect(automation.some((check) => check.state === "failed")).toBe(false);
  });

  it("asks macOS only through an explicit ask, and only for the named app", async () => {
    const { probes, jxa, asked, launched, quit } = fakeProbes({
      apps: { [MAC_HEALTH_BUNDLE_IDS.terminal]: { installed: true, running: true, code: -1744 } },
    });
    await askMacPermission(probes, { capability: "automation", app: "terminal" });
    expect(jxa.shift()?.ask).toBe(false);
    expect([...launched, ...quit]).toEqual([]);
    expect(jxa[0]).toEqual({
      services: null,
      apps: [{ bundleId: MAC_HEALTH_BUNDLE_IDS.terminal, query: false }],
      ask: true,
    });
    expect(jxa.slice(1).every((request) => request.ask === false)).toBe(true);
    await askMacPermission(probes, { capability: "accessibility", app: null });
    expect(asked).toEqual(["accessibility"]);
  });

  it("opens a closed app in the background to ask, shows the answer, and closes the app again", async () => {
    const { probes, jxa, launched, quit } = fakeProbes({});
    const health = await askMacPermission(probes, { capability: "automation", app: "mail" });
    expect(launched).toEqual([MAC_HEALTH_BUNDLE_IDS.mail]);
    expect(quit).toEqual([MAC_HEALTH_BUNDLE_IDS.mail]);
    expect(jxa.filter((request) => request.ask)).toHaveLength(1);
    expect(health.checks.find((check) => check.app === "mail")).toMatchObject({ state: "granted" });
  });

  it("does not open an app that is missing, and never opens DaVinci Resolve", async () => {
    const missing = fakeProbes({
      apps: { [MAC_HEALTH_BUNDLE_IDS.notes]: { installed: false, running: false, code: null } },
    });
    await askMacPermission(missing.probes, { capability: "automation", app: "notes" });
    await askMacPermission(missing.probes, { capability: "automation", app: "davinci-resolve" });
    expect([...missing.launched, ...missing.quit]).toEqual([]);
  });

  it("keeps the clear not-open state when the app cannot open", async () => {
    const { probes, quit } = fakeProbes({ launchFails: true });
    const health = await askMacPermission(probes, { capability: "automation", app: "mail" });
    expect(health.checks.find((check) => check.app === "mail")).toMatchObject({
      state: "not-running",
      reason: "app-not-running",
    });
    expect(quit).toEqual([]);
  });

  it("does not call a new Screen Recording grant denied before the app restarts", async () => {
    const before = fakeProbes({ screen: ["denied"] });
    expect(await askScreenRecording(before.probes)).toBe("restart-needed");
    expect(before.asked).toEqual(["screen-recording"]);
    const now = fakeProbes({ screen: ["denied", "granted"] });
    expect(await askScreenRecording(now.probes)).toBe("granted");
    const already = fakeProbes({ screen: ["granted"] });
    expect(await askScreenRecording(already.probes)).toBe("granted");
    expect(already.asked).toEqual([]);
    const health = await checkMacPermissionHealth(fakeProbes({ screen: ["denied"] }).probes);
    expect(health.checks.find((check) => check.capability === "screen-recording")).toMatchObject({
      state: "denied",
      reason: "screen-recording-off",
    });
  });

  it("gives the owner time to answer a folder or drive dialog", async () => {
    const { probes, waited } = fakeProbes({ volumes: [{ name: "Lexar", path: "/Volumes/Lexar", boot: false }] });
    await askMacPermission(probes, { capability: "files-and-folders", app: null });
    await askMacPermission(probes, { capability: "removable-volumes", app: null });
    expect(waited.map((entry) => entry.path)).toEqual([
      "/Users/owner/Desktop",
      "/Users/owner/Documents",
      "/Users/owner/Downloads",
      "/Volumes/Lexar",
    ]);
    expect(waited.every((entry) => entry.deadlineMs >= 60_000)).toBe(true);
  });

  it("reports every check as failed off macOS", async () => {
    const { probes, jxa } = fakeProbes({});
    const health = await checkMacPermissionHealth({ ...probes, platform: "linux" });
    expect(jxa).toHaveLength(0);
    expect(health.checks.every((check) => check.state === "failed" && check.reason === "unsupported-platform")).toBe(
      true,
    );
  });
});

describe("macOS probe parsing", () => {
  it("separates EPERM and EACCES from other errors", () => {
    expect(fsProbeFromError(Object.assign(new Error("x"), { code: "EPERM" }))).toBe("not-permitted");
    expect(fsProbeFromError(Object.assign(new Error("x"), { code: "EACCES" }))).toBe("not-permitted");
    expect(fsProbeFromError(Object.assign(new Error("x"), { code: "ENOENT" }))).toBe("missing");
    expect(fsProbeFromError(Object.assign(new Error("x"), { code: "EIO" }))).toBe("error");
    expect(fsProbeFromError("text")).toBe("error");
  });

  it("rejects a malformed probe answer", () => {
    expect(parseJxaAnswer("not json")).toBeNull();
    expect(parseJxaAnswer(JSON.stringify({ apps: [{ bundleId: 1 }] }))).toBeNull();
    expect(parseJxaAnswer(JSON.stringify({ preflight: { desktop: "0" }, apps: [] }))).toEqual({
      preflight: {},
      apps: [],
    });
  });

  it("marks a granted app that does not answer the Apple event as failed", () => {
    expect(
      verdictFromAutomation(
        {
          bundleId: MAC_HEALTH_BUNDLE_IDS["davinci-resolve"],
          installed: true,
          running: true,
          code: 0,
          name: null,
          version: null,
          eventError: -1708,
        },
        true,
      ),
    ).toEqual({ state: "failed", reason: "apple-event-failed" });
  });
});
