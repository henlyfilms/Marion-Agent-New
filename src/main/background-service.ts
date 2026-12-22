import { readFileSync } from "node:fs";
import { isDynamicRecord, isOneOf, isString } from "@marion/contracts/runtime-values";
import { Effect, Schema } from "effect";
import { writeFileAtomically } from "../backend/atomic-json-file";
import { APP_BUNDLE_ID } from "./development-profile";

export const BACKGROUND_LAUNCH_SWITCH = "marion-background";
const BACKGROUND_SERVICE_LABEL = `${APP_BUNDLE_ID}.background`;
export const BACKGROUND_SERVICE_PLIST = `${BACKGROUND_SERVICE_LABEL}.plist`;
const BACKGROUND_SERVICE_THROTTLE_SECONDS = 60;
const BACKGROUND_SERVICE_EXIT_TIMEOUT_SECONDS = 45;
export const LOGIN_ITEMS_SETTINGS_URL = "x-apple.systempreferences:com.apple.LoginItems-Settings.extension";
export const BACKGROUND_SERVICE_TEST_FILE_ENV = "MARION_TEST_BACKGROUND_SERVICE_FILE";

const BACKGROUND_SERVICE_STATUSES = ["not-registered", "enabled", "requires-approval", "not-found"] as const;
export type BackgroundServiceStatus = (typeof BACKGROUND_SERVICE_STATUSES)[number];

export class BackgroundServiceFailure extends Schema.TaggedError<BackgroundServiceFailure>()(
  "BackgroundServiceFailure",
  { cause: Schema.Defect() },
) {}

export interface BackgroundServiceRegistrar {
  status: () => Effect.Effect<BackgroundServiceStatus, BackgroundServiceFailure>;
  register: () => Effect.Effect<void, BackgroundServiceFailure>;
  unregister: () => Effect.Effect<void, BackgroundServiceFailure>;
}

export interface LoginItemApi {
  getLoginItemSettings: (options: { type: "agentService"; serviceName: string }) => { status: string };
  setLoginItemSettings: (settings: { openAtLogin: boolean; type: "agentService"; serviceName: string }) => void;
}

export function electronBackgroundServiceRegistrar(api: LoginItemApi): BackgroundServiceRegistrar {
  const service = { type: "agentService", serviceName: BACKGROUND_SERVICE_PLIST } as const;
  const write = (openAtLogin: boolean) =>
    Effect.try({
      try: () => api.setLoginItemSettings({ ...service, openAtLogin }),
      catch: (cause) => new BackgroundServiceFailure({ cause }),
    });
  return {
    status: () =>
      Effect.try({
        try: () => decodeStatus(api.getLoginItemSettings(service).status),
        catch: (cause) => new BackgroundServiceFailure({ cause }),
      }),
    register: () => write(true),
    unregister: () => write(false),
  };
}

function decodeStatus(value: unknown): BackgroundServiceStatus {
  return isOneOf(BACKGROUND_SERVICE_STATUSES, value) ? value : "not-found";
}

interface FakeBackgroundServiceState {
  version: 1;
  status: BackgroundServiceStatus;
  approval: boolean;
  calls: string[];
}

function readFakeState(path: string): FakeBackgroundServiceState {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    parsed = null;
  }
  if (!isDynamicRecord(parsed)) return { version: 1, status: "not-registered", approval: false, calls: [] };
  return {
    version: 1,
    status: decodeStatus(parsed.status),
    approval: parsed.approval === true,
    calls: Array.isArray(parsed.calls) ? parsed.calls.filter(isString) : [],
  };
}

export function fileBackgroundServiceRegistrar(path: string): BackgroundServiceRegistrar {
  const change = (call: string, next: (state: FakeBackgroundServiceState) => BackgroundServiceStatus) =>
    Effect.suspend(() => {
      const state = readFakeState(path);
      const changed = { ...state, status: next(state), calls: [...state.calls, call] };
      return writeFileAtomically(path, `${JSON.stringify(changed)}\n`).pipe(
        Effect.mapError(({ cause }) => new BackgroundServiceFailure({ cause })),
      );
    });
  return {
    status: () => Effect.sync(() => readFakeState(path).status),
    register: () => change("register", (state) => (state.approval ? "requires-approval" : "enabled")),
    unregister: () => change("unregister", () => "not-registered"),
  };
}

export function backgroundServiceRegistrarFor(input: {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  environment: NodeJS.ProcessEnv;
  api: LoginItemApi;
}): BackgroundServiceRegistrar | null {
  if (input.platform !== "darwin") return null;
  const testFile = input.environment[BACKGROUND_SERVICE_TEST_FILE_ENV];
  if (!input.isPackaged) return testFile ? fileBackgroundServiceRegistrar(testFile) : null;
  return electronBackgroundServiceRegistrar(input.api);
}

export function isBackgroundLaunch(argv: readonly string[]): boolean {
  return argv.includes(`--${BACKGROUND_LAUNCH_SWITCH}`);
}

export function relaunchArguments(argv: readonly string[], inBackground: boolean): string[] {
  const kept = argv.slice(1).filter((value) => value !== `--${BACKGROUND_LAUNCH_SWITCH}`);
  return inBackground ? [...kept, `--${BACKGROUND_LAUNCH_SWITCH}`] : kept;
}

export function backgroundServicePlist(input: { executableName: string; bundleId: string }): string {
  const program = `Contents/MacOS/${input.executableName}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "\t<key>Label</key>",
    `\t<string>${BACKGROUND_SERVICE_LABEL}</string>`,
    "\t<key>BundleProgram</key>",
    `\t<string>${program}</string>`,
    "\t<key>ProgramArguments</key>",
    "\t<array>",
    `\t\t<string>${program}</string>`,
    `\t\t<string>--${BACKGROUND_LAUNCH_SWITCH}</string>`,
    "\t</array>",
    "\t<key>AssociatedBundleIdentifiers</key>",
    "\t<array>",
    `\t\t<string>${input.bundleId}</string>`,
    "\t</array>",
    "\t<key>RunAtLoad</key>",
    "\t<true/>",
    "\t<key>KeepAlive</key>",
    "\t<dict>",
    "\t\t<key>SuccessfulExit</key>",
    "\t\t<false/>",
    "\t</dict>",
    "\t<key>ThrottleInterval</key>",
    `\t<integer>${BACKGROUND_SERVICE_THROTTLE_SECONDS}</integer>`,
    "\t<key>ExitTimeOut</key>",
    `\t<integer>${BACKGROUND_SERVICE_EXIT_TIMEOUT_SECONDS}</integer>`,
    "\t<key>AbandonProcessGroup</key>",
    "\t<true/>",
    "\t<key>LimitLoadToSessionType</key>",
    "\t<string>Aqua</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}
