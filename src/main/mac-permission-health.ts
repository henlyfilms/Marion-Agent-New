import { execFile } from "node:child_process";
import { open, opendir, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  MAC_HEALTH_AUTOMATION_APPS,
  MAC_HEALTH_FOLDERS,
  type MacAccessStatus,
  type MacHealthAutomationApp,
  type MacHealthCapability,
  type MacHealthDetail,
  type MacHealthFolder,
  type MacHealthReason,
  type MacHealthState,
  type MacHealthTarget,
  type MacPermissionCheck,
  type MacPermissionHealth,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { MAC_AUTOMATION_BUNDLE_IDS } from "./mac-automation";

const logger = createMarionLogger("mac-permission-health");

export const MAC_HEALTH_BUNDLE_IDS: Record<MacHealthAutomationApp, string> = {
  finder: "com.apple.finder",
  "system-events": "com.apple.systemevents",
  terminal: "com.apple.Terminal",
  "davinci-resolve": "com.blackmagic-design.DaVinciResolve",
  ...MAC_AUTOMATION_BUNDLE_IDS,
};

const LAUNCH_DEADLINE_MS = 10_000;
const LAUNCH_POLL_MS = 250;

const QUERIED_APPS: ReadonlySet<MacHealthAutomationApp> = new Set(["davinci-resolve"]);

const FOLDER_PATHS: Record<MacHealthFolder, string> = {
  desktop: "Desktop",
  documents: "Documents",
  downloads: "Downloads",
};

const TCC_SERVICES = {
  desktop: "kTCCServiceSystemPolicyDesktopFolder",
  documents: "kTCCServiceSystemPolicyDocumentsFolder",
  downloads: "kTCCServiceSystemPolicyDownloadsFolder",
  removable: "kTCCServiceSystemPolicyRemovableVolumes",
} as const;

type PreflightKey = keyof typeof TCC_SERVICES;

const PREFLIGHT_KEYS: readonly PreflightKey[] = ["desktop", "documents", "downloads", "removable"];

const FS_PROBE_DEADLINE_MS = 3_000;
const HEALTH_SCRIPT_DEADLINE_MS = 15_000;
const ASK_SCRIPT_DEADLINE_MS = 120_000;

const PREFLIGHT_GRANTED = 0;
const PREFLIGHT_DENIED = 1;
const PREFLIGHT_NOT_ASKED = 2;

const AE_GRANTED = 0;
const AE_DENIED = -1743;
const AE_NOT_ASKED = -1744;
const AE_NOT_RUNNING = -600;

export type FsProbe = "ok" | "not-permitted" | "missing" | "timeout" | "error";

export interface VolumeEntry {
  name: string;
  path: string;
  boot: boolean;
}

interface JxaAppRequest {
  bundleId: string;
  query: boolean;
}

export interface JxaRequest {
  services: Partial<Record<PreflightKey, string>> | null;
  apps: JxaAppRequest[];
  ask: boolean;
}

export interface JxaAppAnswer {
  bundleId: string;
  installed: boolean;
  running: boolean;
  code: number | null;
  name: string | null;
  version: string | null;
  eventError: number | null;
}

export interface JxaAnswer {
  preflight: Partial<Record<PreflightKey, number>> | null;
  apps: JxaAppAnswer[];
}

export interface MacHealthProbes {
  platform: NodeJS.Platform;
  home: string;
  now: () => Date;
  openForRead: (path: string) => Promise<FsProbe>;
  listFolder: (path: string, deadlineMs?: number) => Promise<FsProbe>;
  listVolumes: () => Promise<VolumeEntry[] | null>;
  runJxa: (request: JxaRequest, deadlineMs: number) => Promise<string>;
  accessibilityTrusted: (askIfNeeded: boolean) => boolean | null;
  screenStatus: () => string | null;
  requestScreen: () => Promise<void>;
  launchHidden: (bundleId: string) => Promise<void>;
  quitIfHidden: (bundleId: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
}

export async function askScreenRecording(
  probes: Pick<MacHealthProbes, "screenStatus" | "requestScreen">,
): Promise<MacAccessStatus> {
  if (probes.screenStatus() === "granted") return "granted";
  await probes.requestScreen();
  const status = probes.screenStatus();
  if (status === null) return "failed";
  return status === "granted" ? "granted" : "restart-needed";
}

export function fsProbeFromError(error: unknown): Exclude<FsProbe, "ok" | "timeout"> {
  const code = isDynamicRecord(error) && typeof error.code === "string" ? error.code : null;
  if (code === "EPERM" || code === "EACCES") return "not-permitted";
  if (code === "ENOENT" || code === "ENOTDIR") return "missing";
  return "error";
}

function fsProbe(operation: () => Promise<void>, deadlineMs: number): Promise<FsProbe> {
  return Effect.runPromise(
    Effect.tryPromise({ try: operation, catch: fsProbeFromError }).pipe(
      Effect.as<FsProbe>("ok"),
      Effect.catch((probe) => Effect.succeed(probe)),
      Effect.timeoutOrElse({ duration: deadlineMs, orElse: () => Effect.succeed<FsProbe>("timeout") }),
    ),
  );
}

export function openForRead(path: string, deadlineMs = FS_PROBE_DEADLINE_MS): Promise<FsProbe> {
  return fsProbe(async () => {
    const handle = await open(path, "r");
    await handle.close();
  }, deadlineMs);
}

export function listFolder(path: string, deadlineMs = FS_PROBE_DEADLINE_MS): Promise<FsProbe> {
  return fsProbe(async () => {
    const folder = await opendir(path);
    try {
      await folder.read();
    } finally {
      await folder.close();
    }
  }, deadlineMs);
}

export async function listVolumes(root = "/Volumes"): Promise<VolumeEntry[] | null> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const volumes: VolumeEntry[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(root, entry.name);
      const target = await realpath(path).catch(() => path);
      volumes.push({ name: entry.name, path, boot: target === "/" });
    }
    return volumes.sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    logger.warn("The mounted volumes could not be listed.", { cause: toLogValue(error) });
    return null;
  }
}

const HEALTH_JXA = [
  'ObjC.import("Foundation");',
  'ObjC.import("AppKit");',
  'ObjC.import("CoreServices");',
  "function fourCC(text) {",
  "  return ((text.charCodeAt(0) << 24) | (text.charCodeAt(1) << 16) | (text.charCodeAt(2) << 8) | text.charCodeAt(3)) >>> 0;",
  "}",
  "function preflight(services) {",
  '  const bundle = $.NSBundle.bundleWithPath("/System/Library/PrivateFrameworks/TCC.framework");',
  "  if (!bundle || bundle.isNil() || !bundle.load) return null;",
  '  ObjC.bindFunction("TCCAccessPreflight", ["int", ["id", "id"]]);',
  "  const out = {};",
  "  for (const key of Object.keys(services)) out[key] = $.TCCAccessPreflight($(services[key]), $());",
  "  return out;",
  "}",
  "function readProperty(target, code) {",
  '  const event = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(fourCC("core"), fourCC("getd"), target, -1, 0);',
  '  const specifier = $.NSAppleEventDescriptor.recordDescriptor.coerceToDescriptorType(fourCC("obj "));',
  '  specifier.setDescriptorForKeyword($.NSAppleEventDescriptor.descriptorWithTypeCode(fourCC("prop")), fourCC("want"));',
  '  specifier.setDescriptorForKeyword($.NSAppleEventDescriptor.descriptorWithEnumCode(fourCC("prop")), fourCC("form"));',
  '  specifier.setDescriptorForKeyword($.NSAppleEventDescriptor.descriptorWithTypeCode(fourCC(code)), fourCC("seld"));',
  '  specifier.setDescriptorForKeyword($.NSAppleEventDescriptor.nullDescriptor, fourCC("from"));',
  '  event.setParamDescriptorForKeyword(specifier, fourCC("----"));',
  "  const error = $();",
  "  const reply = event.sendEventWithOptionsTimeoutError(0x13, 5, error);",
  "  if (!reply || reply.isNil()) return { value: null, error: error.code !== undefined ? Number(error.code) : -1 };",
  '  const failure = reply.paramDescriptorForKeyword(fourCC("errn"));',
  "  if (failure && !failure.isNil()) return { value: null, error: failure.int32Value };",
  '  const result = reply.paramDescriptorForKeyword(fourCC("----"));',
  "  return { value: result && !result.isNil() ? ObjC.unwrap(result.stringValue) : null, error: null };",
  "}",
  "function run(argv) {",
  "  const request = JSON.parse(argv[0]);",
  '  ObjC.bindFunction("AEDeterminePermissionToAutomateTarget", ["int", ["void *", "unsigned int", "unsigned int", "bool"]]);',
  "  const apps = request.apps.map((app) => {",
  "    const installed = !$.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(app.bundleId).isNil();",
  "    const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(app.bundleId).count > 0;",
  "    const empty = { bundleId: app.bundleId, installed, running, code: null, name: null, version: null, eventError: null };",
  "    if (!running) return empty;",
  "    const target = $.NSAppleEventDescriptor.descriptorWithBundleIdentifier(app.bundleId);",
  '    const code = $.AEDeterminePermissionToAutomateTarget(target.aeDesc, fourCC("****"), fourCC("****"), request.ask === true);',
  "    if (code !== 0 || !app.query) return { ...empty, code };",
  '    const name = readProperty(target, "pnam");',
  '    const version = readProperty(target, "vers");',
  "    return { ...empty, code, name: name.value, version: version.value, eventError: name.error ?? version.error };",
  "  });",
  "  return JSON.stringify({ preflight: request.services ? preflight(request.services) : null, apps });",
  "}",
].join("\n");

export function runJxa(request: JxaRequest, deadlineMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "osascript",
      ["-l", "JavaScript", "-e", HEALTH_JXA, JSON.stringify(request)],
      { timeout: deadlineMs, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`osascript failed: ${stderr.trim() || error.message}`));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

const QUIT_HIDDEN_JXA = [
  'ObjC.import("AppKit");',
  "function run(argv) {",
  "  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(argv[0]);",
  "  for (let index = 0; index < apps.count; index += 1) {",
  "    const app = apps.objectAtIndex(index);",
  "    if (!app.active && (app.hidden || Number(app.activationPolicy) !== 0)) app.terminate;",
  "  }",
  "}",
].join("\n");

function runTool(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: LAUNCH_DEADLINE_MS }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`${command} failed: ${stderr.trim() || error.message}`));
      else resolve();
    });
  });
}

export function launchHidden(bundleId: string): Promise<void> {
  return runTool("open", ["-g", "-j", "-b", bundleId]);
}

export function quitIfHidden(bundleId: string): Promise<void> {
  return runTool("osascript", ["-l", "JavaScript", "-e", QUIT_HIDDEN_JXA, bundleId]);
}

function optionalNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, 200) : null;
}

function parseAppAnswer(value: unknown): JxaAppAnswer | null {
  if (!isDynamicRecord(value) || typeof value.bundleId !== "string") return null;
  if (typeof value.installed !== "boolean" || typeof value.running !== "boolean") return null;
  return {
    bundleId: value.bundleId,
    installed: value.installed,
    running: value.running,
    code: optionalNumber(value.code),
    name: optionalText(value.name),
    version: optionalText(value.version),
    eventError: optionalNumber(value.eventError),
  };
}

function parsePreflight(value: unknown): Partial<Record<PreflightKey, number>> | null {
  if (!isDynamicRecord(value)) return null;
  const preflight: Partial<Record<PreflightKey, number>> = {};
  for (const key of PREFLIGHT_KEYS) {
    const code = optionalNumber(value[key]);
    if (code !== null) preflight[key] = code;
  }
  return preflight;
}

export function parseJxaAnswer(output: string): JxaAnswer | null {
  let value: unknown;
  try {
    value = JSON.parse(output.trim());
  } catch {
    return null;
  }
  if (!isDynamicRecord(value) || !Array.isArray(value.apps)) return null;
  const apps: JxaAppAnswer[] = [];
  for (const entry of value.apps) {
    const app = parseAppAnswer(entry);
    if (!app) return null;
    apps.push(app);
  }
  return { preflight: parsePreflight(value.preflight), apps };
}

interface Verdict {
  state: MacHealthState;
  reason: MacHealthReason;
}

function verdictFromFsProbe(probe: FsProbe): Verdict {
  if (probe === "ok") return { state: "granted", reason: "probe-ok" };
  if (probe === "not-permitted") return { state: "denied", reason: "probe-not-permitted" };
  if (probe === "timeout") return { state: "failed", reason: "probe-timeout" };
  return { state: "failed", reason: "probe-error" };
}

function verdictFromPreflight(code: number | null | undefined): Verdict {
  if (code === PREFLIGHT_GRANTED) return { state: "granted", reason: "probe-ok" };
  if (code === PREFLIGHT_DENIED) return { state: "denied", reason: "macos-reports-denied" };
  if (code === PREFLIGHT_NOT_ASKED) return { state: "not-asked", reason: "macos-not-asked" };
  return { state: "failed", reason: "probe-error" };
}

export function verdictFromAutomation(answer: JxaAppAnswer | null, queried: boolean): Verdict {
  if (!answer) return { state: "failed", reason: "probe-error" };
  if (!answer.installed) return { state: "not-installed", reason: "app-not-installed" };
  if (!answer.running || answer.code === AE_NOT_RUNNING) return { state: "not-running", reason: "app-not-running" };
  if (answer.code === AE_DENIED) return { state: "denied", reason: "macos-reports-denied" };
  if (answer.code === AE_NOT_ASKED) return { state: "not-asked", reason: "macos-not-asked" };
  if (answer.code !== AE_GRANTED) return { state: "failed", reason: "probe-error" };
  if (!queried) return { state: "granted", reason: "probe-ok" };
  return answer.eventError === null && answer.name !== null
    ? { state: "granted", reason: "apple-event-ok" }
    : { state: "failed", reason: "apple-event-failed" };
}

function verdictFromAccessibility(trusted: boolean | null): Verdict {
  if (trusted === null) return { state: "failed", reason: "probe-error" };
  return trusted ? { state: "granted", reason: "probe-ok" } : { state: "denied", reason: "macos-reports-denied" };
}

function verdictFromScreenStatus(status: string | null): Verdict {
  if (status === "granted") return { state: "granted", reason: "probe-ok" };
  if (status === "denied") return { state: "denied", reason: "screen-recording-off" };
  if (status === "restricted") return { state: "denied", reason: "macos-reports-denied" };
  if (status === "not-determined") return { state: "not-asked", reason: "macos-not-asked" };
  return { state: "failed", reason: "probe-error" };
}

const SUMMARY_ORDER: readonly MacHealthState[] = ["denied", "failed", "not-asked"];

function summarizeDetails(details: readonly MacHealthDetail[], empty: Verdict): Verdict {
  if (details.length === 0) return empty;
  for (const state of SUMMARY_ORDER) {
    const match = details.find((detail) => detail.state === state);
    if (match) return { state, reason: match.reason };
  }
  return { state: "granted", reason: "probe-ok" };
}

function check(
  capability: MacHealthCapability,
  verdict: Verdict,
  extra: Partial<Pick<MacPermissionCheck, "app" | "details" | "appVersion">> = {},
): MacPermissionCheck {
  return {
    capability,
    app: extra.app ?? null,
    state: verdict.state,
    reason: verdict.reason,
    details: extra.details ?? [],
    appVersion: extra.appVersion ?? null,
  };
}

async function gatedListing(
  probes: MacHealthProbes,
  path: string,
  fullDiskAccess: boolean,
  preflight: number | undefined,
): Promise<Verdict> {
  if (fullDiskAccess || preflight === PREFLIGHT_GRANTED) return verdictFromFsProbe(await probes.listFolder(path));
  return verdictFromPreflight(preflight);
}

async function foldersCheck(
  probes: MacHealthProbes,
  fullDiskAccess: boolean,
  preflight: JxaAnswer["preflight"],
): Promise<MacPermissionCheck> {
  const details: MacHealthDetail[] = [];
  for (const folder of MAC_HEALTH_FOLDERS) {
    const verdict = await gatedListing(
      probes,
      join(probes.home, FOLDER_PATHS[folder]),
      fullDiskAccess,
      preflight?.[folder],
    );
    details.push({ name: folder, ...verdict });
  }
  return check("files-and-folders", summarizeDetails(details, { state: "failed", reason: "probe-error" }), {
    details,
  });
}

async function volumesCheck(
  probes: MacHealthProbes,
  fullDiskAccess: boolean,
  preflight: JxaAnswer["preflight"],
): Promise<MacPermissionCheck> {
  const volumes = await probes.listVolumes();
  if (volumes === null) return check("removable-volumes", { state: "failed", reason: "probe-error" });
  const details: MacHealthDetail[] = [];
  for (const volume of volumes.filter((entry) => !entry.boot)) {
    const verdict = await gatedListing(probes, volume.path, fullDiskAccess, preflight?.removable);
    details.push({ name: volume.name, ...verdict });
  }
  const reported = fullDiskAccess ? null : verdictFromPreflight(preflight?.removable);
  const emptyVerdict =
    reported?.state === "denied" ? reported : { state: "not-tested" as const, reason: "no-volumes" as const };
  return check("removable-volumes", summarizeDetails(details, emptyVerdict), { details });
}

function automationRequest(apps: readonly MacHealthAutomationApp[]): JxaAppRequest[] {
  return apps.map((app) => ({ bundleId: MAC_HEALTH_BUNDLE_IDS[app], query: QUERIED_APPS.has(app) }));
}

function automationChecks(answer: JxaAnswer | null): MacPermissionCheck[] {
  return MAC_HEALTH_AUTOMATION_APPS.map((app) => {
    const found = answer?.apps.find((entry) => entry.bundleId === MAC_HEALTH_BUNDLE_IDS[app]) ?? null;
    const queried = QUERIED_APPS.has(app);
    return check("automation", verdictFromAutomation(found, queried), {
      app,
      appVersion: queried ? (found?.version ?? null) : null,
    });
  });
}

async function readJxa(probes: MacHealthProbes, request: JxaRequest, deadlineMs: number): Promise<JxaAnswer | null> {
  try {
    const answer = parseJxaAnswer(await probes.runJxa(request, deadlineMs));
    if (!answer) logger.warn("The macOS permission probe sent an answer that could not be read.");
    return answer;
  } catch (error) {
    logger.warn("The macOS permission probe failed.", { cause: toLogValue(error) });
    return null;
  }
}

function unsupportedHealth(probes: MacHealthProbes): MacPermissionHealth {
  const verdict: Verdict = { state: "failed", reason: "unsupported-platform" };
  return {
    checkedAt: probes.now().toISOString(),
    checks: [
      check("full-disk-access", verdict),
      check("files-and-folders", verdict),
      check("removable-volumes", verdict),
      check("accessibility", verdict),
      check("screen-recording", verdict),
      ...MAC_HEALTH_AUTOMATION_APPS.map((app) => check("automation", verdict, { app })),
    ],
  };
}

export const TCC_DATABASE_PATH = join("Library", "Application Support", "com.apple.TCC", "TCC.db");

export async function checkMacPermissionHealth(probes: MacHealthProbes): Promise<MacPermissionHealth> {
  if (probes.platform !== "darwin") return unsupportedHealth(probes);
  const fullDisk = verdictFromFsProbe(await probes.openForRead(join(probes.home, TCC_DATABASE_PATH)));
  const [folderAnswer, automationAnswer] = await Promise.all([
    readJxa(probes, { services: TCC_SERVICES, apps: [], ask: false }, HEALTH_SCRIPT_DEADLINE_MS),
    readJxa(
      probes,
      { services: null, apps: automationRequest(MAC_HEALTH_AUTOMATION_APPS), ask: false },
      HEALTH_SCRIPT_DEADLINE_MS,
    ),
  ]);
  const fullDiskAccess = fullDisk.state === "granted";
  const preflight = folderAnswer?.preflight ?? null;
  return {
    checkedAt: probes.now().toISOString(),
    checks: [
      check("full-disk-access", fullDisk),
      await foldersCheck(probes, fullDiskAccess, preflight),
      await volumesCheck(probes, fullDiskAccess, preflight),
      check("accessibility", verdictFromAccessibility(probes.accessibilityTrusted(false))),
      check("screen-recording", verdictFromScreenStatus(probes.screenStatus())),
      ...automationChecks(automationAnswer),
    ],
  };
}

async function askFolders(probes: MacHealthProbes): Promise<void> {
  for (const folder of MAC_HEALTH_FOLDERS)
    await probes.listFolder(join(probes.home, FOLDER_PATHS[folder]), ASK_SCRIPT_DEADLINE_MS);
}

async function askVolumes(probes: MacHealthProbes): Promise<void> {
  const volumes = await probes.listVolumes();
  for (const volume of volumes ?? []) if (!volume.boot) await probes.listFolder(volume.path, ASK_SCRIPT_DEADLINE_MS);
}

async function readApp(probes: MacHealthProbes, app: MacHealthAutomationApp): Promise<JxaAppAnswer | null> {
  const answer = await readJxa(
    probes,
    { services: null, apps: [{ bundleId: MAC_HEALTH_BUNDLE_IDS[app], query: false }], ask: false },
    HEALTH_SCRIPT_DEADLINE_MS,
  );
  return answer?.apps[0] ?? null;
}

async function openHidden(probes: MacHealthProbes, app: MacHealthAutomationApp): Promise<boolean> {
  if (QUERIED_APPS.has(app)) return false;
  const found = await readApp(probes, app);
  if (!found?.installed || found.running) return false;
  try {
    await probes.launchHidden(MAC_HEALTH_BUNDLE_IDS[app]);
  } catch (error) {
    logger.warn("The app could not be opened in the background.", { app, cause: toLogValue(error) });
    return false;
  }
  for (let waited = 0; waited < LAUNCH_DEADLINE_MS; waited += LAUNCH_POLL_MS) {
    if ((await readApp(probes, app))?.running) return true;
    await probes.sleep(LAUNCH_POLL_MS);
  }
  logger.warn("The app did not open in time.", { app });
  return true;
}

async function askAutomation(probes: MacHealthProbes, app: MacHealthAutomationApp): Promise<MacPermissionHealth> {
  const opened = await openHidden(probes, app);
  try {
    await readJxa(probes, { services: null, apps: automationRequest([app]), ask: true }, ASK_SCRIPT_DEADLINE_MS);
    return await checkMacPermissionHealth(probes);
  } finally {
    if (opened)
      await probes
        .quitIfHidden(MAC_HEALTH_BUNDLE_IDS[app])
        .catch((error) => logger.warn("The app could not be closed.", { app, cause: toLogValue(error) }));
  }
}

export async function askMacPermission(probes: MacHealthProbes, target: MacHealthTarget): Promise<MacPermissionHealth> {
  if (probes.platform === "darwin") {
    if (target.capability === "automation" && target.app) return askAutomation(probes, target.app);
    if (target.capability === "files-and-folders") await askFolders(probes);
    if (target.capability === "removable-volumes") await askVolumes(probes);
    if (target.capability === "accessibility") probes.accessibilityTrusted(true);
    if (target.capability === "screen-recording") await askScreenRecording(probes);
  }
  return checkMacPermissionHealth(probes);
}
