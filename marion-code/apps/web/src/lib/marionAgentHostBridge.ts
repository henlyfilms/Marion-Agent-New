import { applyWindowControlsSpace, reportWindowDragGaps } from "./windowTitleStrip";

export type ExternalSessionsOperation =
  | "list"
  | "read"
  | "continue"
  | "open"
  | "update"
  | "thread"
  | "copy"
  | "takeOver";

type ExternalSessionsResultMessage =
  | {
      readonly type: "marion-code:external-sessions-result";
      readonly requestId: string;
      readonly ok: true;
      readonly value: unknown;
    }
  | {
      readonly type: "marion-code:external-sessions-result";
      readonly requestId: string;
      readonly ok: false;
      readonly error: string | null;
    };

export type MarionAgentHostIncomingMessage =
  | { readonly type: "marion-code:phone-project-hint"; readonly text: string }
  | { readonly type: "marion-code:set-theme"; readonly appearance: "light" | "soft" | "dark" }
  | { readonly type: "marion-code:open-workspace"; readonly workspaceRoot: string }
  | {
      readonly type: "marion-code:open-thread";
      readonly workspaceRoot: string;
      readonly threadId: string;
    }
  | { readonly type: "marion-code:open-usage-prices"; readonly model: string | null }
  | {
      readonly type: "marion-code:pick-folder-result";
      readonly requestId: string;
      readonly path: string | null;
    }
  | ExternalSessionsResultMessage
  | { readonly type: "marion-code:focus" }
  | { readonly type: "marion-code:set-shown"; readonly shown: boolean }
  | { readonly type: "marion-code:set-window-controls"; readonly controls: WindowControlsSpace }
  | { readonly type: "marion-code:set-toggle-shortcut"; readonly shortcut: ToggleShortcut }
  | {
      readonly type: "marion-code:set-host-shortcuts";
      readonly shortcuts: readonly HostShortcut[];
    };

export const HOST_SHORTCUT_COMMANDS = ["openSettings", "showShortcuts", "newAgent"] as const;
export type HostShortcutCommand = (typeof HOST_SHORTCUT_COMMANDS)[number];

export interface HostShortcut {
  readonly command: HostShortcutCommand;
  readonly shortcut: ToggleShortcut;
}

export interface WindowControlsSpace {
  readonly left: number;
  readonly right: number;
  readonly height: number;
}

export interface WindowDragStrip {
  readonly height: number;
  readonly gaps: readonly { readonly left: number; readonly width: number }[];
}

export interface ToggleShortcut {
  readonly code: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

export type MarionAgentHostOutgoingMessage =
  | { readonly type: "marion-code:ready" }
  | { readonly type: "marion-code:toggle-host" }
  | { readonly type: "marion-code:host-shortcut"; readonly command: HostShortcutCommand }
  | { readonly type: "marion-code:drag-gaps"; readonly strip: WindowDragStrip }
  | {
      readonly type: "marion-code:pick-folder";
      readonly requestId: string;
      readonly initialPath?: string;
    }
  | {
      readonly type: "marion-code:external-sessions-request";
      readonly requestId: string;
      readonly op: ExternalSessionsOperation;
      readonly input: unknown;
    }
  | { readonly type: "marion-code:open-external"; readonly url: string };

export type MarionAgentOpenRequest =
  | { readonly kind: "workspace"; readonly workspaceRoot: string }
  | {
      readonly kind: "thread";
      readonly workspaceRoot: string;
      readonly threadId: string;
      readonly unarchive?: true;
    }
  | { readonly kind: "usage-prices"; readonly model: string | null };

export const MARION_AGENT_HOST_ORIGIN_PARAM = "hostOrigin";
export const MARION_AGENT_HOST_SURFACE_PARAM = "hostSurface";
export const MARION_AGENT_HOST_TERMINAL_PARAM = "hostTerminal";

export interface MarionAgentPageAddress {
  readonly protocol: string;
  readonly hostname: string;
  readonly port: string;
}

const MAX_WORKSPACE_ROOT_LENGTH = 4096;
const MAX_THREAD_ID_LENGTH = 512;
const MAX_MODEL_LENGTH = 512;
const MAX_HOST_ERROR_LENGTH = 2000;
const EXTERNAL_SESSIONS_TIMEOUT_MS = 60_000;
const CONTINUE_SESSION_TIMEOUT_MS = 180_000;
const MARION_AGENT_APP_ORIGIN = "marion-app://app";
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

const pendingFolderPicks = new Map<string, (path: string | null) => void>();
const pendingExternalSessionRequests = new Map<
  string,
  (message: ExternalSessionsResultMessage) => void
>();
const shownListeners = new Set<() => void>();
const openRequestListeners = new Set<(request: MarionAgentOpenRequest) => void>();
const themeListeners = new Set<(appearance: "light" | "soft" | "dark") => void>();
const queuedOpenRequests: MarionAgentOpenRequest[] = [];
let bridgeInstalled = false;
let pickSequence = 0;
let externalSessionsSequence = 0;
const externalSessionsPageKey = Date.now().toString(36);
let toggleShortcut: ToggleShortcut | null = null;
let hostShortcuts: readonly HostShortcut[] = [];
let hiddenByHost = false;
let focusWhenShown: (() => void) | null = null;
let pageOwnsShortcut: (event: KeyboardEvent) => boolean = () => false;
let resolvedHostOrigin: string | null | undefined;
let unknownHostOriginReported = false;

function defaultToggleShortcut(): ToggleShortcut {
  const mac = typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac");
  return { code: "KeyM", ctrl: !mac, alt: false, shift: true, meta: mac };
}

function parseToggleShortcut(value: unknown): ToggleShortcut | null {
  if (!isRecord(value) || typeof value.code !== "string" || value.code.length === 0) return null;
  const { code, ctrl, alt, shift, meta } = value;
  if (
    typeof ctrl !== "boolean" ||
    typeof alt !== "boolean" ||
    typeof shift !== "boolean" ||
    typeof meta !== "boolean"
  ) {
    return null;
  }
  return { code, ctrl, alt, shift, meta };
}

const MAX_HOST_SHORTCUTS = HOST_SHORTCUT_COMMANDS.length;

function parseHostShortcuts(value: unknown): HostShortcut[] | null {
  if (!Array.isArray(value) || value.length > MAX_HOST_SHORTCUTS) return null;
  const parsed: HostShortcut[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const command = HOST_SHORTCUT_COMMANDS.find((candidate) => candidate === entry.command);
    const shortcut = parseToggleShortcut(entry.shortcut);
    if (command === undefined || shortcut === null) return null;
    parsed.push({ command, shortcut });
  }
  return parsed;
}

export function hostShortcutForEvent(
  event: KeyboardEvent,
  shortcuts: readonly HostShortcut[],
): HostShortcutCommand | null {
  const found = shortcuts.find((entry) => matchesToggleShortcut(event, entry.shortcut));
  return found ? found.command : null;
}

export function setMarionCodeShortcutOwner(owns: (event: KeyboardEvent) => boolean): () => void {
  pageOwnsShortcut = owns;
  return () => {
    if (pageOwnsShortcut === owns) pageOwnsShortcut = () => false;
  };
}

const MAX_WINDOW_CONTROLS_SPACE = 400;

function parseWindowControlsSpace(value: unknown): WindowControlsSpace | null {
  if (!isRecord(value)) return null;
  const { left, right, height } = value;
  const valid = (distance: unknown): distance is number =>
    typeof distance === "number" && distance >= 0 && distance <= MAX_WINDOW_CONTROLS_SPACE;
  return valid(left) && valid(right) && valid(height) ? { left, right, height } : null;
}

function shortcutCodeOfEvent(event: KeyboardEvent): string {
  if (/^[a-z]$/i.test(event.key)) return `Key${event.key.toUpperCase()}`;
  if (/^[0-9]$/.test(event.key)) return `Digit${event.key}`;
  return event.code;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

export function matchesToggleShortcut(event: KeyboardEvent, shortcut: ToggleShortcut): boolean {
  if (event.isComposing || shortcutCodeOfEvent(event) !== shortcut.code) return false;
  if (event.ctrlKey !== shortcut.ctrl || event.altKey !== shortcut.alt) return false;
  if (event.shiftKey !== shortcut.shift || event.metaKey !== shortcut.meta) return false;
  return shortcut.ctrl || shortcut.meta || shortcut.alt || !isEditableTarget(event.target);
}

export function isMarionAgentEmbedded(): boolean {
  if (typeof window === "undefined") return false;
  if (window.self !== window.top) return true;
  try {
    return new URLSearchParams(window.location.search).get("embedded") === "marion-agent";
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function boundedText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed.length > maxLength ? null : trimmed;
}

function isPhoneAppOrigin(parsed: URL, page: MarionAgentPageAddress | undefined): boolean {
  return (
    page !== undefined &&
    page.protocol === "https:" &&
    parsed.protocol === "https:" &&
    parsed.hostname === page.hostname &&
    parsed.port !== "" &&
    parsed.port !== page.port
  );
}

export function isAllowedMarionAgentHostOrigin(
  origin: string,
  page?: MarionAgentPageAddress,
): boolean {
  if (origin === MARION_AGENT_APP_ORIGIN) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin) return false;
  if (parsed.protocol === "http:" && LOOPBACK_HOSTNAMES.has(parsed.hostname)) return true;
  return isPhoneAppOrigin(parsed, page);
}

let phoneSurface = false;
let phoneProjectHint = "";
const phoneProjectListeners = new Set<() => void>();

export function marionAgentPhoneProjectHint(): string {
  return phoneProjectHint;
}

export function subscribeMarionAgentPhoneProjectHint(listener: () => void): () => void {
  phoneProjectListeners.add(listener);
  return () => {
    phoneProjectListeners.delete(listener);
  };
}
let terminalOff = false;

export function isMarionAgentPhoneSurface(): boolean {
  return phoneSurface;
}

export function isMarionAgentTerminalOff(): boolean {
  return terminalOff;
}

function readTerminalOff(): boolean {
  try {
    return (
      new URLSearchParams(window.location.search).get(MARION_AGENT_HOST_TERMINAL_PARAM) === "off"
    );
  } catch {
    return false;
  }
}

function readPhoneSurface(): boolean {
  if (window.parent === window) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return (
      params.get("embedded") === "marion-agent" &&
      params.get(MARION_AGENT_HOST_SURFACE_PARAM) === "phone"
    );
  } catch {
    return false;
  }
}

export function resolveMarionAgentHostOrigin(input: {
  readonly ancestorOrigins: ArrayLike<string> | undefined;
  readonly search: string;
  readonly page?: MarionAgentPageAddress;
}): string | null {
  const declared = new URLSearchParams(input.search).get(MARION_AGENT_HOST_ORIGIN_PARAM);
  const parent = input.ancestorOrigins === undefined ? undefined : input.ancestorOrigins[0];
  if (input.ancestorOrigins !== undefined && parent === undefined) return null;
  if (parent !== undefined && declared !== null && declared !== parent) return null;
  const origin = parent ?? declared;
  return origin !== null && isAllowedMarionAgentHostOrigin(origin, input.page) ? origin : null;
}

export function parseMarionAgentHostMessage(data: unknown): MarionAgentHostIncomingMessage | null {
  if (!isRecord(data) || typeof data.type !== "string") return null;
  switch (data.type) {
    case "marion-code:phone-project-hint": {
      const text = boundedText(data.text, 512);
      return text === null ? null : { type: "marion-code:phone-project-hint", text };
    }
    case "marion-code:set-theme": {
      const appearance = data.appearance;
      if (appearance !== "light" && appearance !== "soft" && appearance !== "dark") return null;
      return { type: "marion-code:set-theme", appearance };
    }
    case "marion-code:open-workspace": {
      const workspaceRoot = boundedText(data.workspaceRoot, MAX_WORKSPACE_ROOT_LENGTH);
      return workspaceRoot === null ? null : { type: "marion-code:open-workspace", workspaceRoot };
    }
    case "marion-code:open-thread": {
      const workspaceRoot = boundedText(data.workspaceRoot, MAX_WORKSPACE_ROOT_LENGTH);
      const threadId = boundedText(data.threadId, MAX_THREAD_ID_LENGTH);
      if (workspaceRoot === null || threadId === null) return null;
      return { type: "marion-code:open-thread", workspaceRoot, threadId };
    }
    case "marion-code:open-usage-prices": {
      if (data.model !== null && data.model !== undefined && typeof data.model !== "string")
        return null;
      return {
        type: "marion-code:open-usage-prices",
        model: boundedText(data.model, MAX_MODEL_LENGTH),
      };
    }
    case "marion-code:pick-folder-result": {
      if (typeof data.requestId !== "string" || data.requestId.length === 0) return null;
      const path = data.path;
      return {
        type: "marion-code:pick-folder-result",
        requestId: data.requestId,
        path: typeof path === "string" && path.length > 0 ? path : null,
      };
    }
    case "marion-code:external-sessions-result": {
      if (typeof data.requestId !== "string" || data.requestId.length === 0) return null;
      const answer = {
        type: "marion-code:external-sessions-result",
        requestId: data.requestId,
      } as const;
      if (data.ok === true) return { ...answer, ok: true, value: data.value };
      if (data.ok !== false) return null;
      const error = typeof data.error === "string" ? data.error.trim() : "";
      return { ...answer, ok: false, error: error.slice(0, MAX_HOST_ERROR_LENGTH) || null };
    }
    case "marion-code:focus":
      return { type: "marion-code:focus" };
    case "marion-code:set-shown":
      return typeof data.shown === "boolean"
        ? { type: "marion-code:set-shown", shown: data.shown }
        : null;
    case "marion-code:set-toggle-shortcut": {
      const shortcut = parseToggleShortcut(data.shortcut);
      return shortcut === null ? null : { type: "marion-code:set-toggle-shortcut", shortcut };
    }
    case "marion-code:set-host-shortcuts": {
      const shortcuts = parseHostShortcuts(data.shortcuts);
      return shortcuts === null ? null : { type: "marion-code:set-host-shortcuts", shortcuts };
    }
    case "marion-code:set-window-controls": {
      const controls = parseWindowControlsSpace(data.controls);
      return controls === null ? null : { type: "marion-code:set-window-controls", controls };
    }
    default:
      return null;
  }
}

export function parseMarionAgentStartupOpenRequest(search: string): MarionAgentOpenRequest | null {
  const params = new URLSearchParams(search);
  if (params.get("openUsagePrices") === "1") {
    return {
      kind: "usage-prices",
      model: boundedText(params.get("usagePriceModel"), MAX_MODEL_LENGTH),
    };
  }
  const workspaceRoot = boundedText(params.get("openWorkspace"), MAX_WORKSPACE_ROOT_LENGTH);
  if (workspaceRoot === null) return null;
  const rawThreadId = params.get("openThread");
  if (rawThreadId === null) return { kind: "workspace", workspaceRoot };
  const threadId = boundedText(rawThreadId, MAX_THREAD_ID_LENGTH);
  return threadId === null
    ? { kind: "workspace", workspaceRoot }
    : { kind: "thread", workspaceRoot, threadId };
}

function marionAgentHostOrigin(): string | null {
  if (resolvedHostOrigin !== undefined) return resolvedHostOrigin;
  if (typeof window === "undefined" || window.parent === window) return null;
  const ancestorOrigins: ArrayLike<string> | undefined = window.location.ancestorOrigins;
  resolvedHostOrigin = resolveMarionAgentHostOrigin({
    ancestorOrigins,
    search: window.location.search,
    page: {
      protocol: window.location.protocol,
      hostname: window.location.hostname,
      port: window.location.port,
    },
  });
  return resolvedHostOrigin;
}

export function postToMarionAgentHost(message: MarionAgentHostOutgoingMessage): boolean {
  if (typeof window === "undefined" || window.parent === window) return false;
  const origin = marionAgentHostOrigin();
  if (origin === null) {
    if (!unknownHostOriginReported) {
      unknownHostOriginReported = true;
      console.warn(
        "[marion-agent-bridge] The host origin is unknown. Messages to the host are not sent.",
        { type: message.type },
      );
    }
    return false;
  }
  window.parent.postMessage(message, origin);
  return true;
}

function deliverOpenRequest(request: MarionAgentOpenRequest): void {
  if (openRequestListeners.size === 0) {
    queuedOpenRequests.push(request);
    return;
  }
  for (const listener of openRequestListeners) {
    listener(request);
  }
}

export function setShownByMarionAgent(shown: boolean): void {
  const changed = hiddenByHost === shown;
  hiddenByHost = !shown;
  if (changed) for (const listener of shownListeners) listener();
  if (!shown) return;
  const focus = focusWhenShown;
  focusWhenShown = null;
  focus?.();
}

export function isShownByMarionAgent(): boolean {
  return !hiddenByHost;
}

export function subscribeShownByMarionAgent(listener: () => void): () => void {
  shownListeners.add(listener);
  return () => {
    shownListeners.delete(listener);
  };
}

export function postponeFocusWhileHidden(focus: () => void): boolean {
  if (!hiddenByHost) return false;
  focusWhenShown = focus;
  return true;
}

export function installMarionAgentHostBridge(): void {
  if (bridgeInstalled || typeof window === "undefined") return;
  bridgeInstalled = true;

  hiddenByHost =
    window.parent !== window &&
    new URLSearchParams(window.location.search).get("embedded") === "marion-agent";
  phoneSurface = readPhoneSurface();
  if (phoneSurface) document.documentElement.dataset.marionAgentPhone = "true";
  terminalOff = phoneSurface && readTerminalOff();
  const startupRequest = parseMarionAgentStartupOpenRequest(window.location.search);
  if (startupRequest !== null) queuedOpenRequests.push(startupRequest);

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent || window.parent === window) return;
    const hostOrigin = marionAgentHostOrigin();
    if (hostOrigin === null || event.origin !== hostOrigin) return;
    const message = parseMarionAgentHostMessage(event.data);
    if (message === null) return;

    switch (message.type) {
      case "marion-code:pick-folder-result": {
        const resolver = pendingFolderPicks.get(message.requestId);
        if (!resolver) return;
        pendingFolderPicks.delete(message.requestId);
        resolver(message.path);
        return;
      }
      case "marion-code:external-sessions-result": {
        pendingExternalSessionRequests.get(message.requestId)?.(message);
        return;
      }
      case "marion-code:open-workspace": {
        deliverOpenRequest({ kind: "workspace", workspaceRoot: message.workspaceRoot });
        return;
      }
      case "marion-code:open-thread": {
        deliverOpenRequest({
          kind: "thread",
          workspaceRoot: message.workspaceRoot,
          threadId: message.threadId,
        });
        return;
      }
      case "marion-code:open-usage-prices": {
        deliverOpenRequest({ kind: "usage-prices", model: message.model });
        return;
      }
      case "marion-code:phone-project-hint": {
        if (!phoneSurface || phoneProjectHint === message.text) return;
        phoneProjectHint = message.text;
        for (const listener of phoneProjectListeners) listener();
        return;
      }
      case "marion-code:set-theme": {
        for (const listener of themeListeners) {
          listener(message.appearance);
        }
        return;
      }
      case "marion-code:focus": {
        window.focus();
        return;
      }
      case "marion-code:set-shown": {
        setShownByMarionAgent(message.shown);
        return;
      }
      case "marion-code:set-toggle-shortcut": {
        toggleShortcut = message.shortcut;
        return;
      }
      case "marion-code:set-host-shortcuts": {
        hostShortcuts = message.shortcuts;
        return;
      }
      case "marion-code:set-window-controls": {
        applyWindowControlsSpace(message.controls);
        return;
      }
    }
  });

  if (isMarionAgentEmbedded()) {
    reportWindowDragGaps((strip) =>
      postToMarionAgentHost({ type: "marion-code:drag-gaps", strip }),
    );
    window.addEventListener(
      "keydown",
      (event: KeyboardEvent) => {
        if (!matchesToggleShortcut(event, toggleShortcut ?? defaultToggleShortcut())) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) postToMarionAgentHost({ type: "marion-code:toggle-host" });
      },
      true,
    );
    window.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const command = hostShortcutForEvent(event, hostShortcuts);
      if (command === null || pageOwnsShortcut(event)) return;
      event.preventDefault();
      if (!event.repeat) postToMarionAgentHost({ type: "marion-code:host-shortcut", command });
    });
    const openInBrowser = (href: string): boolean => {
      if (!href.startsWith("https://") && !href.startsWith("http://")) return false;
      if (href.startsWith(window.location.origin)) return false;
      return postToMarionAgentHost({ type: "marion-code:open-external", url: href });
    };
    const openWindow = window.open.bind(window);
    window.open = (url?: string | URL, target?: string, features?: string) => {
      if (url !== undefined && url !== "") {
        try {
          if (openInBrowser(new URL(String(url), window.location.href).href)) return null;
        } catch {
          return null;
        }
      }
      return openWindow(url, target, features);
    };
    document.addEventListener("click", (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const anchor = event.target.closest('a[target="_blank"][href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (openInBrowser(anchor.href)) event.preventDefault();
    });
  }
}

export function subscribeMarionAgentOpenRequests(
  listener: (request: MarionAgentOpenRequest) => void,
): () => void {
  installMarionAgentHostBridge();
  openRequestListeners.add(listener);
  while (queuedOpenRequests.length > 0) {
    const next = queuedOpenRequests.shift();
    if (next) listener(next);
  }
  return () => {
    openRequestListeners.delete(listener);
  };
}

export function subscribeMarionAgentThemeSync(
  listener: (appearance: "light" | "soft" | "dark") => void,
): () => void {
  installMarionAgentHostBridge();
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
}

export function requestMarionAgentPickFolder(initialPath?: string): Promise<string | null> {
  installMarionAgentHostBridge();
  if (!isMarionAgentEmbedded()) return Promise.resolve(null);
  const requestId = `mc-pick-${++pickSequence}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingFolderPicks.delete(requestId);
      resolve(null);
    }, 120_000);
    pendingFolderPicks.set(requestId, (picked) => {
      window.clearTimeout(timer);
      resolve(picked);
    });
    const posted = postToMarionAgentHost({
      type: "marion-code:pick-folder",
      requestId,
      ...(initialPath ? { initialPath } : {}),
    });
    if (!posted) {
      window.clearTimeout(timer);
      pendingFolderPicks.delete(requestId);
      resolve(null);
    }
  });
}

export function requestMarionAgentOpenExternal(url: string): boolean {
  if (!isMarionAgentEmbedded()) return false;
  return postToMarionAgentHost({ type: "marion-code:open-external", url });
}

/** Opens a thread of this computer the same way as a request from Marion Agent. */
export function openLocalThread(workspaceRoot: string, threadId: string): void {
  deliverOpenRequest({ kind: "thread", workspaceRoot, threadId });
}

export function openLocalThreadFromArchive(workspaceRoot: string, threadId: string): void {
  deliverOpenRequest({ kind: "thread", workspaceRoot, threadId, unarchive: true });
}

export type ExternalSessionsAnswer =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly reason: "unavailable" | "timeout" | "failed";
      readonly error: string | null;
    };

export function requestMarionAgentExternalSessions(
  op: ExternalSessionsOperation,
  input?: unknown,
): Promise<ExternalSessionsAnswer> {
  installMarionAgentHostBridge();
  const unavailable = { ok: false, reason: "unavailable", error: null } as const;
  if (!isMarionAgentEmbedded()) return Promise.resolve(unavailable);
  const requestId = `mc-sessions-${externalSessionsPageKey}-${++externalSessionsSequence}`;
  return new Promise((resolve) => {
    const settle = (answer: ExternalSessionsAnswer) => {
      window.clearTimeout(timer);
      pendingExternalSessionRequests.delete(requestId);
      resolve(answer);
    };
    const timer = window.setTimeout(
      () => settle({ ok: false, reason: "timeout", error: null }),
      op === "continue" || op === "copy"
        ? CONTINUE_SESSION_TIMEOUT_MS
        : EXTERNAL_SESSIONS_TIMEOUT_MS,
    );
    pendingExternalSessionRequests.set(requestId, (message) =>
      settle(
        message.ok
          ? { ok: true, value: message.value }
          : { ok: false, reason: "failed", error: message.error },
      ),
    );
    const posted = postToMarionAgentHost({
      type: "marion-code:external-sessions-request",
      requestId,
      op,
      input,
    });
    if (!posted) settle(unavailable);
  });
}
