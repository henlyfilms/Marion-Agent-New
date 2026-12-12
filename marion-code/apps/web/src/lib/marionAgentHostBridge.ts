export type MarionAgentHostIncomingMessage =
  | { readonly type: "marion-code:set-theme"; readonly appearance: "light" | "soft" | "dark" }
  | { readonly type: "marion-code:open-workspace"; readonly workspaceRoot: string }
  | {
      readonly type: "marion-code:pick-folder-result";
      readonly requestId: string;
      readonly path: string | null;
    }
  | { readonly type: "marion-code:focus" }
  | { readonly type: "marion-code:set-toggle-shortcut"; readonly shortcut: ToggleShortcut };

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
  | {
      readonly type: "marion-code:pick-folder";
      readonly requestId: string;
      readonly initialPath?: string;
    }
  | { readonly type: "marion-code:open-external"; readonly url: string };

const pendingFolderPicks = new Map<string, (path: string | null) => void>();
const workspaceListeners = new Set<(workspaceRoot: string) => void>();
const themeListeners = new Set<(appearance: "light" | "soft" | "dark") => void>();
const queuedWorkspaces: string[] = [];
let bridgeInstalled = false;
let pickSequence = 0;
let toggleShortcut: ToggleShortcut | null = null;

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

export function postToMarionAgentHost(message: MarionAgentHostOutgoingMessage): void {
  if (typeof window === "undefined" || window.parent === window) return;
  window.parent.postMessage(message, "*");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function installMarionAgentHostBridge(): void {
  if (bridgeInstalled || typeof window === "undefined") return;
  bridgeInstalled = true;

  try {
    const initialWorkspace = new URLSearchParams(window.location.search)
      .get("openWorkspace")
      ?.trim();
    if (initialWorkspace) {
      queuedWorkspaces.push(initialWorkspace);
    }
  } catch {}

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    if (!isRecord(event.data) || typeof event.data.type !== "string") return;

    switch (event.data.type) {
      case "marion-code:pick-folder-result": {
        const requestId = event.data.requestId;
        const path = event.data.path;
        if (typeof requestId !== "string") return;
        const resolver = pendingFolderPicks.get(requestId);
        if (!resolver) return;
        pendingFolderPicks.delete(requestId);
        resolver(typeof path === "string" && path.length > 0 ? path : null);
        return;
      }
      case "marion-code:open-workspace": {
        const workspaceRoot = event.data.workspaceRoot;
        if (typeof workspaceRoot !== "string" || workspaceRoot.trim().length === 0) return;
        if (workspaceListeners.size === 0) {
          queuedWorkspaces.push(workspaceRoot.trim());
          return;
        }
        for (const listener of workspaceListeners) {
          listener(workspaceRoot.trim());
        }
        return;
      }
      case "marion-code:set-theme": {
        const appearance = event.data.appearance;
        if (appearance !== "light" && appearance !== "soft" && appearance !== "dark") return;
        for (const listener of themeListeners) {
          listener(appearance);
        }
        return;
      }
      case "marion-code:focus": {
        window.focus();
        return;
      }
      case "marion-code:set-toggle-shortcut": {
        const shortcut = parseToggleShortcut(event.data.shortcut);
        if (shortcut) toggleShortcut = shortcut;
        return;
      }
    }
  });

  if (isMarionAgentEmbedded()) {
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
    const openInBrowser = (href: string): boolean => {
      if (!href.startsWith("https://") && !href.startsWith("http://")) return false;
      if (href.startsWith(window.location.origin)) return false;
      postToMarionAgentHost({ type: "marion-code:open-external", url: href });
      return true;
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

export function subscribeMarionAgentWorkspaceOpen(
  listener: (workspaceRoot: string) => void,
): () => void {
  installMarionAgentHostBridge();
  workspaceListeners.add(listener);
  while (queuedWorkspaces.length > 0) {
    const next = queuedWorkspaces.shift();
    if (next) listener(next);
  }
  return () => {
    workspaceListeners.delete(listener);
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
    postToMarionAgentHost({
      type: "marion-code:pick-folder",
      requestId,
      ...(initialPath ? { initialPath } : {}),
    });
  });
}

export function requestMarionAgentOpenExternal(url: string): boolean {
  if (!isMarionAgentEmbedded()) return false;
  postToMarionAgentHost({ type: "marion-code:open-external", url });
  return true;
}
