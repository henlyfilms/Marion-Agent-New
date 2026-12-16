import {
  type LocalSigningSetupResult,
  type LocalSigningStatus,
  type LocalSigningStep,
  MAC_HEALTH_AUTOMATION_APPS,
  type MacHealthAutomationApp,
  type MacHealthTarget,
  type MacPermissionCheck,
  type MacPermissionHealth,
} from "@marion/contracts/ipc";

const RUNNING_APPS: ReadonlySet<MacHealthAutomationApp> = new Set(["finder", "terminal", "davinci-resolve", "notes"]);

function automationCheck(app: MacHealthAutomationApp, asked: ReadonlySet<MacHealthAutomationApp>): MacPermissionCheck {
  const base = { capability: "automation" as const, app, details: [], appVersion: null };
  if (!RUNNING_APPS.has(app)) return { ...base, state: "not-running", reason: "app-not-running" };
  if (app === "davinci-resolve") return { ...base, state: "granted", reason: "apple-event-ok", appVersion: "21.1.1" };
  if (app === "terminal" && !asked.has(app)) return { ...base, state: "not-asked", reason: "macos-not-asked" };
  return { ...base, state: "granted", reason: "probe-ok" };
}

export function sampleMacPermissionHealth(
  asked: ReadonlySet<MacHealthAutomationApp> = new Set(),
  checkedAt = new Date().toISOString(),
): MacPermissionHealth {
  return {
    checkedAt,
    checks: [
      {
        capability: "full-disk-access",
        app: null,
        state: "granted",
        reason: "probe-ok",
        details: [],
        appVersion: null,
      },
      {
        capability: "files-and-folders",
        app: null,
        state: "granted",
        reason: "probe-ok",
        details: [
          { name: "desktop", state: "granted", reason: "probe-ok" },
          { name: "documents", state: "granted", reason: "probe-ok" },
          { name: "downloads", state: "granted", reason: "probe-ok" },
        ],
        appVersion: null,
      },
      {
        capability: "removable-volumes",
        app: null,
        state: "denied",
        reason: "probe-not-permitted",
        details: [
          { name: "Lexar", state: "granted", reason: "probe-ok" },
          { name: "SSK SSD", state: "denied", reason: "probe-not-permitted" },
        ],
        appVersion: null,
      },
      {
        capability: "accessibility",
        app: null,
        state: "denied",
        reason: "macos-reports-denied",
        details: [],
        appVersion: null,
      },
      {
        capability: "screen-recording",
        app: null,
        state: "granted",
        reason: "probe-ok",
        details: [],
        appVersion: null,
      },
      ...MAC_HEALTH_AUTOMATION_APPS.map((app) => automationCheck(app, asked)),
    ],
  };
}

export function createMockMacPermissions() {
  const asked = new Set<MacHealthAutomationApp>();
  let status: LocalSigningStatus = { signer: "missing", appSignature: "ad-hoc", canSetUp: true };
  const progress = new Set<(step: LocalSigningStep) => void>();
  return {
    health: async () => sampleMacPermissionHealth(asked),
    askHealth: async (target: MacHealthTarget) => {
      if (target.app) asked.add(target.app);
      return sampleMacPermissionHealth(asked);
    },
    signingStatus: async () => status,
    setUpSigning: async (): Promise<LocalSigningSetupResult> => {
      for (const step of ["starting", "trusting", "key-access", "finishing"] as const)
        for (const listener of progress) listener(step);
      status = { signer: "ready", appSignature: status.appSignature, canSetUp: true };
      return { status, failure: null };
    },
    onSigningProgress: (listener: (step: LocalSigningStep) => void) => {
      progress.add(listener);
      return () => {
        progress.delete(listener);
      };
    },
  };
}
