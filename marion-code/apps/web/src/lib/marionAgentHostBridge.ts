export type MarionAgentHostIncomingMessage =
  | { readonly type: "marion-code:set-theme"; readonly appearance: "light" | "soft" | "dark" }
  | { readonly type: "marion-code:open-workspace"; readonly workspaceRoot: string }
  | {
      readonly type: "marion-code:pick-folder-result";
      readonly requestId: string;
      readonly path: string | null;
    }
  | { readonly type: "marion-code:focus" };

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
    const initialWorkspace = new URLSearchParams(window.location.search).get("openWorkspace")?.trim();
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
    }
  });

  if (isMarionAgentEmbedded()) {
    window.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const primary = navigator.platform.toLowerCase().includes("mac") ? event.metaKey : event.ctrlKey;
      if (primary && event.shiftKey && !event.altKey && event.code === "KeyM") {
        event.preventDefault();
        event.stopImmediatePropagation();
        postToMarionAgentHost({ type: "marion-code:toggle-host" });
      }
    });
    document.addEventListener("click", (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const anchor = event.target.closest('a[target="_blank"][href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.href;
      if (!href.startsWith("https://") && !href.startsWith("http://")) return;
      if (href.startsWith(window.location.origin)) return;
      event.preventDefault();
      postToMarionAgentHost({ type: "marion-code:open-external", url: href });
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
