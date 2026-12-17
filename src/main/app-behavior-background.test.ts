import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { AppBehaviorService } from "./app-behavior-service";
import {
  BackgroundMode,
  rememberUpdateRelaunch,
  takeBackgroundRelaunch,
  writeBackgroundRelaunch,
} from "./background-mode";
import { fileBackgroundServiceRegistrar, relaunchArguments } from "./background-service";
import type { LoginItem } from "./login-item";

const folders: string[] = [];

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "marion-background-"));
  folders.push(path);
  return path;
}

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fakeLoginItem(initial: boolean): LoginItem & { enabled: () => boolean } {
  let enabled = initial;
  return {
    enabled: () => enabled,
    read: () => Effect.sync(() => enabled),
    write: (next) =>
      Effect.sync(() => {
        enabled = next;
      }),
    refresh: () => Effect.void,
  };
}

function service(root: string, loginItem: LoginItem | null = null) {
  const fakeFile = join(root, "service.json");
  const behavior = new AppBehaviorService({
    path: join(root, "app-behavior.json"),
    loginItem,
    offersBackground: true,
    menuBar: true,
    offersKeepAwake: true,
    offersQuitGuard: true,
    backgroundService: fileBackgroundServiceRegistrar(fakeFile),
  });
  return { behavior, fakeFile };
}

function calls(fakeFile: string): string[] {
  return JSON.parse(readFileSync(fakeFile, "utf8")).calls;
}

describe("always run in the background", () => {
  it("is off by default and registers nothing", async () => {
    const root = folder();
    const { behavior, fakeFile } = service(root);
    await Effect.runPromise(behavior.load());
    const preference = await Effect.runPromise(behavior.get());
    expect(preference.backgroundService).toBe("off");
    expect(behavior.runsInBackground).toBe(false);
    await Effect.runPromise(behavior.refreshBackgroundService());
    expect(() => readFileSync(fakeFile)).toThrow();
  });

  it("registers the service, removes the old login item and keeps the choice", async () => {
    const root = folder();
    const loginItem = fakeLoginItem(true);
    const { behavior, fakeFile } = service(root, loginItem);
    await Effect.runPromise(behavior.load());
    const preference = await Effect.runPromise(behavior.set({ backgroundService: true }));
    expect(preference.backgroundService).toBe("on");
    expect(preference.launchAtLogin).toBeNull();
    expect(loginItem.enabled()).toBe(false);
    expect(calls(fakeFile)).toEqual(["register"]);
    expect(JSON.parse(readFileSync(join(root, "app-behavior.json"), "utf8")).runInBackground).toBe(true);

    const reloaded = service(root).behavior;
    await Effect.runPromise(reloaded.load());
    expect(reloaded.runsInBackground).toBe(true);
  });

  it("shows when macOS needs approval in Login Items", async () => {
    const root = folder();
    const { behavior, fakeFile } = service(root);
    writeFileSync(fakeFile, JSON.stringify({ version: 1, status: "not-registered", approval: true, calls: [] }));
    await Effect.runPromise(behavior.load());
    const preference = await Effect.runPromise(behavior.set({ backgroundService: true }));
    expect(preference.backgroundService).toBe("needs-approval");
  });

  it("removes the service fully when switched off", async () => {
    const root = folder();
    const { behavior, fakeFile } = service(root);
    await Effect.runPromise(behavior.load());
    await Effect.runPromise(behavior.set({ backgroundService: true }));
    const preference = await Effect.runPromise(behavior.set({ backgroundService: false }));
    expect(preference.backgroundService).toBe("off");
    expect(calls(fakeFile)).toEqual(["register", "unregister"]);
    expect(JSON.parse(readFileSync(fakeFile, "utf8")).status).toBe("not-registered");
    expect(behavior.runsInBackground).toBe(false);
  });

  it("registers again after an update or a move removed the registration", async () => {
    const root = folder();
    const { behavior, fakeFile } = service(root);
    await Effect.runPromise(behavior.load());
    await Effect.runPromise(behavior.set({ backgroundService: true }));
    writeFileSync(fakeFile, JSON.stringify({ version: 1, status: "not-found", approval: false, calls: [] }));
    await Effect.runPromise(behavior.refreshBackgroundService());
    expect(calls(fakeFile)).toEqual(["register"]);
    expect((await Effect.runPromise(behavior.get())).backgroundService).toBe("on");
  });

  it("removes a registration that is left when the setting is off", async () => {
    const root = folder();
    const { behavior, fakeFile } = service(root);
    writeFileSync(fakeFile, JSON.stringify({ version: 1, status: "enabled", approval: false, calls: [] }));
    await Effect.runPromise(behavior.load());
    await Effect.runPromise(behavior.refreshBackgroundService());
    expect(calls(fakeFile)).toEqual(["unregister"]);
  });

  it("keeps the other app behavior values when the service changes", async () => {
    const root = folder();
    const { behavior } = service(root);
    await Effect.runPromise(behavior.load());
    await Effect.runPromise(behavior.set({ keepAwake: true, quitGuard: "always" }));
    await Effect.runPromise(behavior.set({ backgroundService: true }));
    const preference = await Effect.runPromise(behavior.get());
    expect(preference.keepAwake).toBe(true);
    expect(preference.quitGuard).toBe("always");
  });
});

describe("background mode", () => {
  function fakeApp() {
    const steps: string[] = [];
    return {
      steps,
      app: {
        setActivationPolicy: (policy: "regular" | "accessory") => {
          steps.push(policy);
        },
        showDock: async () => {
          steps.push("show");
        },
        hideDock: () => {
          steps.push("hide");
        },
      },
    };
  }

  it("starts with no Dock icon and shows it when a window opens", () => {
    const { steps, app } = fakeApp();
    const mode = new BackgroundMode({ startedInBackground: true, app, log: () => undefined });
    expect(mode.inBackground).toBe(true);
    expect(steps).toEqual(["accessory", "hide"]);
    void mode.enterForeground();
    expect(mode.inBackground).toBe(false);
    mode.enterBackground();
    expect(mode.inBackground).toBe(true);
    expect(steps).toEqual(["accessory", "hide", "regular", "show", "accessory", "hide"]);
  });

  it("changes nothing for a normal start", () => {
    const { steps, app } = fakeApp();
    const mode = new BackgroundMode({ startedInBackground: false, app, log: () => undefined });
    expect(mode.inBackground).toBe(false);
    void mode.enterForeground();
    expect(steps).toEqual([]);
  });

  it("restarts with a window when the window is open, also if launchd started the process", () => {
    const { app } = fakeApp();
    const argv = ["/App/Contents/MacOS/Marion Agent", "--marion-background", "--lang=en"];
    const mode = new BackgroundMode({ startedInBackground: true, app, log: () => undefined });
    expect(relaunchArguments(argv, mode.inBackground)).toEqual(["--lang=en", "--marion-background"]);
    void mode.enterForeground();
    expect(relaunchArguments(argv, mode.inBackground)).toEqual(["--lang=en"]);
    mode.enterBackground();
    expect(relaunchArguments(argv, mode.inBackground)).toEqual(["--lang=en", "--marion-background"]);
  });

  it("restarts in the background when a window start went to the background", () => {
    const { app } = fakeApp();
    const argv = ["/App/Contents/MacOS/Marion Agent", "--lang=en"];
    const mode = new BackgroundMode({ startedInBackground: false, app, log: () => undefined });
    expect(relaunchArguments(argv, mode.inBackground)).toEqual(["--lang=en"]);
    mode.enterBackground();
    expect(relaunchArguments(argv, mode.inBackground)).toEqual(["--lang=en", "--marion-background"]);
    void mode.enterForeground();
    expect(relaunchArguments(argv, mode.inBackground)).toEqual(["--lang=en"]);
  });

  it("reopens after an update the way the app was at the update", () => {
    const root = folder();
    const now = Date.parse("2026-12-17T10:00:00.000Z");
    const later = Date.parse("2026-12-17T10:02:00.000Z");
    rememberUpdateRelaunch(root, true, now);
    expect(takeBackgroundRelaunch(root, later)).toBe(true);
    rememberUpdateRelaunch(root, true, now);
    rememberUpdateRelaunch(root, false, now);
    expect(takeBackgroundRelaunch(root, later)).toBe(false);
    rememberUpdateRelaunch(root, false, now);
    expect(takeBackgroundRelaunch(root, later)).toBe(false);
  });

  it("reopens in the background after an update only once and only soon", () => {
    const root = folder();
    const now = Date.parse("2026-12-17T10:00:00.000Z");
    writeBackgroundRelaunch(root, now);
    expect(takeBackgroundRelaunch(root, Date.parse("2026-12-17T10:05:00.000Z"))).toBe(true);
    expect(takeBackgroundRelaunch(root, Date.parse("2026-12-17T10:05:00.000Z"))).toBe(false);
    writeBackgroundRelaunch(root, now);
    expect(takeBackgroundRelaunch(root, Date.parse("2026-12-17T10:30:00.000Z"))).toBe(false);
  });
});
