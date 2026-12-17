import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  BACKGROUND_LAUNCH_SWITCH,
  BACKGROUND_SERVICE_PLIST,
  BACKGROUND_SERVICE_TEST_FILE_ENV,
  backgroundServicePlist,
  backgroundServiceRegistrarFor,
  electronBackgroundServiceRegistrar,
  fileBackgroundServiceRegistrar,
  isBackgroundLaunch,
  type LoginItemApi,
} from "./background-service";

const folders: string[] = [];

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "marion-background-service-"));
  folders.push(path);
  return path;
}

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

function recordingApi(status: string): LoginItemApi & { writes: unknown[]; reads: unknown[] } {
  const writes: unknown[] = [];
  const reads: unknown[] = [];
  return {
    writes,
    reads,
    getLoginItemSettings: (options) => {
      reads.push(options);
      return { status };
    },
    setLoginItemSettings: (settings) => {
      writes.push(settings);
    },
  };
}

describe("background service plist", () => {
  const plist = backgroundServicePlist({ executableName: "Marion Agent", bundleId: "app.marion.agent.next" });

  it("is the plist that the package ships", () => {
    const shipped = readFileSync(resolve(__dirname, "../../build/launch-agent", BACKGROUND_SERVICE_PLIST), "utf8");
    expect(shipped).toBe(plist);
  });

  it("restarts only after a crash, with a throttle", () => {
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/);
    const throttle = /<key>ThrottleInterval<\/key>\s*<integer>(\d+)<\/integer>/.exec(plist);
    expect(Number(throttle?.[1])).toBeGreaterThanOrEqual(30);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
  });

  it("starts the bundle program with the background switch in the owner's GUI session", () => {
    expect(plist).toContain("<key>BundleProgram</key>\n\t<string>Contents/MacOS/Marion Agent</string>");
    expect(plist).toContain(`<string>--${BACKGROUND_LAUNCH_SWITCH}</string>`);
    expect(plist).toMatch(/<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
    expect(plist).toContain("<string>app.marion.agent.next</string>");
    expect(plist).not.toMatch(/\/Applications\//);
  });

  it("gives the shutdown more time than the app's quit deadline", () => {
    const exit = /<key>ExitTimeOut<\/key>\s*<integer>(\d+)<\/integer>/.exec(plist);
    expect(Number(exit?.[1])).toBeGreaterThan(32);
  });
});

describe("background service registration", () => {
  it("uses the agent service of SMAppService through Electron", async () => {
    const api = recordingApi("requires-approval");
    const registrar = electronBackgroundServiceRegistrar(api);
    await Effect.runPromise(registrar.register());
    await Effect.runPromise(registrar.unregister());
    expect(await Effect.runPromise(registrar.status())).toBe("requires-approval");
    expect(api.writes).toEqual([
      { type: "agentService", serviceName: BACKGROUND_SERVICE_PLIST, openAtLogin: true },
      { type: "agentService", serviceName: BACKGROUND_SERVICE_PLIST, openAtLogin: false },
    ]);
    expect(api.reads).toEqual([{ type: "agentService", serviceName: BACKGROUND_SERVICE_PLIST }]);
  });

  it("reads an unknown status as not found", async () => {
    const registrar = electronBackgroundServiceRegistrar(recordingApi("something-new"));
    expect(await Effect.runPromise(registrar.status())).toBe("not-found");
  });

  it("keeps the fake state in a file and records each call", async () => {
    const path = join(folder(), "service.json");
    const registrar = fileBackgroundServiceRegistrar(path);
    expect(await Effect.runPromise(registrar.status())).toBe("not-registered");
    await Effect.runPromise(registrar.register());
    expect(await Effect.runPromise(registrar.status())).toBe("enabled");
    await Effect.runPromise(registrar.unregister());
    expect(await Effect.runPromise(registrar.status())).toBe("not-registered");
    expect(JSON.parse(readFileSync(path, "utf8")).calls).toEqual(["register", "unregister"]);
  });

  it("reports that macOS needs approval when the fake asks for it", async () => {
    const path = join(folder(), "service.json");
    writeFileSync(path, JSON.stringify({ version: 1, status: "not-registered", approval: true, calls: [] }));
    const registrar = fileBackgroundServiceRegistrar(path);
    await Effect.runPromise(registrar.register());
    expect(await Effect.runPromise(registrar.status())).toBe("requires-approval");
  });

  it("is offered only on macOS, and in a development build only with the test file", () => {
    const api = recordingApi("enabled");
    expect(backgroundServiceRegistrarFor({ platform: "linux", isPackaged: true, environment: {}, api })).toBeNull();
    expect(backgroundServiceRegistrarFor({ platform: "darwin", isPackaged: false, environment: {}, api })).toBeNull();
    expect(
      backgroundServiceRegistrarFor({
        platform: "darwin",
        isPackaged: false,
        environment: { [BACKGROUND_SERVICE_TEST_FILE_ENV]: join(folder(), "service.json") },
        api,
      }),
    ).not.toBeNull();
    expect(
      backgroundServiceRegistrarFor({
        platform: "darwin",
        isPackaged: true,
        environment: { [BACKGROUND_SERVICE_TEST_FILE_ENV]: "/ignored" },
        api,
      }),
    ).not.toBeNull();
  });

  it("finds the background switch in the launch arguments", () => {
    expect(
      isBackgroundLaunch(["/Applications/Marion Agent.app/Contents/MacOS/Marion Agent", "--marion-background"]),
    ).toBe(true);
    expect(isBackgroundLaunch(["Marion Agent", "marion-agent://plugin/x"])).toBe(false);
  });
});
