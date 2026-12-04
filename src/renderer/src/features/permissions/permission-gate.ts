import type { MacAccessItem, MacAccessState, MacAutomationTarget, MarionDesktopApi } from "@marion/contracts/ipc";
import { createSignal } from "solid-js";
import { appPort } from "../../app-port";

export type PermissionContext =
  | { kind: "settings" }
  | { kind: "voice" }
  | { kind: "app"; plugin: string }
  | { kind: "screenshots" };

export type PermissionPrompt =
  | { kind: "mac-access"; item: MacAccessItem; context: PermissionContext }
  | { kind: "screenshots-folder" }
  | { kind: "sign-in"; provider: string };

interface PendingPrompt {
  prompt: PermissionPrompt;
  answer: (allowed: boolean) => void;
}

export interface PermissionGate {
  current: () => PermissionPrompt | null;
  shown: () => PermissionPrompt | null;
  request: (prompt: PermissionPrompt) => Promise<boolean>;
  answer: (allowed: boolean) => void;
}

export function createPermissionGate(): PermissionGate {
  const queue: PendingPrompt[] = [];
  let active: PendingPrompt | null = null;
  const [current, setCurrent] = createSignal<PermissionPrompt | null>(null);
  const [shown, setShown] = createSignal<PermissionPrompt | null>(null);

  function showNext(): void {
    active = queue.shift() ?? null;
    const prompt = active?.prompt ?? null;
    setCurrent(prompt);
    if (prompt) setShown(prompt);
  }

  return {
    current,
    shown,
    request: (prompt) =>
      new Promise<boolean>((resolve) => {
        queue.push({ prompt, answer: resolve });
        if (!active) showNext();
      }),
    answer: (allowed) => {
      const answered = active;
      if (!answered) return;
      showNext();
      answered.answer(allowed);
    },
  };
}

export const permissionGate = createPermissionGate();

const STATE_KNOWN_ITEMS: ReadonlySet<MacAccessItem> = new Set(["microphone", "screen-recording"]);

export function needsExplanation(item: MacAccessItem, state: MacAccessState): boolean {
  if (state === "granted" || state === "denied" || state === "restricted") return false;
  if (state === "not-determined") return true;
  return !STATE_KNOWN_ITEMS.has(item);
}

export type MacAccessStatePort = Pick<MarionDesktopApi["macAutomation"], "accessState">;

export async function explainMacAccess(
  gate: Pick<PermissionGate, "request">,
  port: MacAccessStatePort,
  item: MacAccessItem,
  context: PermissionContext,
): Promise<boolean> {
  const state = await port.accessState(item).catch((): MacAccessState => "unknown");
  if (!needsExplanation(item, state)) return true;
  return gate.request({ kind: "mac-access", item, context });
}

export async function explainedAutomationTargets(
  gate: Pick<PermissionGate, "request">,
  targets: readonly MacAutomationTarget[],
  plugin: string,
): Promise<MacAutomationTarget[]> {
  const allowed: MacAutomationTarget[] = [];
  for (const target of targets)
    if (await gate.request({ kind: "mac-access", item: target, context: { kind: "app", plugin } }))
      allowed.push(target);
  return allowed;
}

export function microphoneSkippedError(): Error {
  return new DOMException("Microphone access was skipped.", "NotAllowedError");
}

function bridgedMacAccess(): MacAccessStatePort | null {
  try {
    return appPort().macAutomation ?? null;
  } catch {
    return null;
  }
}

export async function ensureMicrophoneExplained(
  gate: Pick<PermissionGate, "request"> = permissionGate,
  port: MacAccessStatePort | null = bridgedMacAccess(),
): Promise<void> {
  if (!port) return;
  if (!(await explainMacAccess(gate, port, "microphone", { kind: "voice" }))) throw microphoneSkippedError();
}

const NO_BROWSER_SIGN_IN = new Set(["opencode"]);

export function signInOpensBrowser(provider: string): boolean {
  return !NO_BROWSER_SIGN_IN.has(provider);
}

export function activatedByUser(): boolean {
  return typeof navigator !== "undefined" && navigator.userActivation?.isActive === true;
}

export async function confirmBrowserSignIn(
  gate: Pick<PermissionGate, "request">,
  input: { providerId: string; providerName: string; userActivated: boolean },
): Promise<boolean> {
  if (input.userActivated || !signInOpensBrowser(input.providerId)) return true;
  return gate.request({ kind: "sign-in", provider: input.providerName });
}

const SCREENSHOTS_FOLDER_ALLOWED_KEY = "marion:screenshots-folder-allowed";

type FlagStorage = Pick<Storage, "getItem" | "setItem">;

function flagStorage(): FlagStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function screenshotsFolderAllowed(storage: FlagStorage | null = flagStorage()): boolean {
  try {
    return storage?.getItem(SCREENSHOTS_FOLDER_ALLOWED_KEY) === "true";
  } catch {
    return false;
  }
}

function rememberScreenshotsFolderAllowed(storage: FlagStorage | null): void {
  try {
    storage?.setItem(SCREENSHOTS_FOLDER_ALLOWED_KEY, "true");
  } catch {
    return;
  }
}

export async function explainScreenshotsFolder(
  gate: Pick<PermissionGate, "request">,
  storage: FlagStorage | null = flagStorage(),
): Promise<boolean> {
  if (screenshotsFolderAllowed(storage)) return true;
  if (!(await gate.request({ kind: "screenshots-folder" }))) return false;
  rememberScreenshotsFolderAllowed(storage);
  return true;
}
