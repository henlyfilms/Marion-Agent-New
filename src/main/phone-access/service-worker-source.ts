export const PHONE_SERVICE_WORKER_PATH = "/sw.js";

const PHONE_OPEN_HASH_KEY = "marion-open";

const PHONE_OPEN_MESSAGE = "marion:open-alert";

const PHONE_WORKER_PROBLEM_MESSAGE = "marion:worker-problem";

interface WorkerEvent {
  waitUntil(promise: Promise<unknown>): void;
}

interface WorkerFetchEvent extends WorkerEvent {
  request: Request;
  respondWith(response: Promise<Response>): void;
}

interface RawOpenTarget {
  agentId?: string;
  threadId?: string | null;
  channelId?: string;
}

interface RawPushPayload {
  title?: string;
  body?: string;
  tag?: string;
  open?: RawOpenTarget | null;
}

interface NotificationData {
  open?: RawOpenTarget | null;
}

interface WorkerPushEvent extends WorkerEvent {
  data: { json(): RawPushPayload | null } | null;
}

interface WorkerNotification {
  data: NotificationData | null;
  close(): void;
}

interface WorkerNotificationEvent extends WorkerEvent {
  notification: WorkerNotification;
}

interface WorkerClient {
  url: string;
  focus(): Promise<WorkerClient>;
  postMessage(message: unknown): void;
}

interface WorkerScope {
  location: Location;
  registration: {
    showNotification(
      title: string,
      options: { body: string; tag: string; data: NotificationData; icon: string; badge: string },
    ): Promise<void>;
  };
  clients: {
    claim(): Promise<void>;
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<WorkerClient[]>;
    openWindow(url: string): Promise<WorkerClient | null>;
  };
  addEventListener(type: "install" | "activate", listener: (event: WorkerEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: WorkerFetchEvent) => void): void;
  addEventListener(type: "push", listener: (event: WorkerPushEvent) => void): void;
  addEventListener(type: "notificationclick", listener: (event: WorkerNotificationEvent) => void): void;
}

interface OpenTarget {
  agentId: string;
  threadId: string | null;
  channelId?: string;
}

interface PushContent {
  title: string;
  body: string;
  tag: string;
  open: OpenTarget | null;
}

interface WorkerSettings {
  version: string;
  openHashKey: string;
  openMessage: string;
  problemMessage: string;
  fallbackTitle: string;
}

function marionPhoneWorker(scope: WorkerScope, settings: WorkerSettings): void {
  const cacheName = `marion-shell-${settings.version}`;
  const shellKey = "/";
  const privatePrefixes = ["/__marion/", "/pair", "/sw.js"];

  async function storeShell(response: Response): Promise<void> {
    if (response.status !== 200 || response.redirected || response.type !== "basic") return;
    const cache = await caches.open(cacheName);
    await cache.put(shellKey, response);
  }

  async function primeShell(): Promise<void> {
    const response = await fetch(shellKey, { credentials: "same-origin", cache: "no-store" });
    await storeShell(response);
  }

  async function navigate(request: Request): Promise<Response> {
    try {
      const response = await fetch(request);
      if (response.status === 200) await storeShell(response.clone());
      return response;
    } catch (error) {
      const cached = await caches.match(shellKey, { cacheName });
      if (cached) return cached;
      throw error;
    }
  }

  async function asset(request: Request): Promise<Response> {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.status === 200 && response.type === "basic") await cache.put(request, response.clone());
    return response;
  }

  function report(text: string, error: unknown): Promise<void> {
    return scope.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const window of windows)
        window.postMessage({ type: settings.problemMessage, text: `${text}: ${String(error)}` });
    });
  }

  function text(value: string | undefined): string | null {
    return typeof value === "string" ? value : null;
  }

  function parseOpen(value: RawOpenTarget | null | undefined): OpenTarget | null {
    if (typeof value !== "object" || value === null) return null;
    const agentId = text(value.agentId);
    if (agentId === null) return null;
    const channelId = text(value.channelId);
    const target: OpenTarget = { agentId, threadId: text(value.threadId ?? undefined) };
    if (channelId !== null) target.channelId = channelId;
    return target;
  }

  function readPush(event: WorkerPushEvent): PushContent {
    const fallback: PushContent = { title: settings.fallbackTitle, body: "", tag: "marion", open: null };
    if (!event.data) return fallback;
    let parsed: RawPushPayload | null = null;
    try {
      parsed = event.data.json();
    } catch (error) {
      event.waitUntil(report("A push alert could not be read", error));
      return fallback;
    }
    if (typeof parsed !== "object" || parsed === null) return fallback;
    return {
      title: text(parsed.title) ?? fallback.title,
      body: text(parsed.body) ?? "",
      tag: text(parsed.tag) ?? fallback.tag,
      open: parseOpen(parsed.open),
    };
  }

  function readOpen(data: NotificationData | null): OpenTarget | null {
    if (typeof data !== "object" || data === null) return null;
    return parseOpen(data.open);
  }

  scope.addEventListener("install", (event) => {
    event.waitUntil(primeShell().catch((error: unknown) => report("The app shell could not be saved", error)));
  });

  scope.addEventListener("activate", (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter((name) => name.startsWith("marion-shell-") && name !== cacheName)
              .map((name) => caches.delete(name)),
          ),
        )
        .then(() => scope.clients.claim()),
    );
  });

  scope.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (url.origin !== scope.location.origin) return;
    if (privatePrefixes.some((prefix) => url.pathname.startsWith(prefix))) return;
    if (request.mode === "navigate") {
      event.respondWith(navigate(request));
      return;
    }
    if (url.pathname.startsWith("/assets/") && url.search === "") event.respondWith(asset(request));
  });

  scope.addEventListener("push", (event) => {
    const { title, body, tag, open } = readPush(event);
    event.waitUntil(
      scope.registration.showNotification(title, {
        body,
        tag,
        data: { open },
        icon: "/__marion/icon-192.png",
        badge: "/__marion/icon-192.png",
      }),
    );
  });

  scope.addEventListener("notificationclick", (event) => {
    const open = readOpen(event.notification.data);
    event.notification.close();
    event.waitUntil(
      scope.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
        const existing = windows[0];
        if (existing) {
          await existing.focus();
          existing.postMessage({ type: settings.openMessage, open });
          return;
        }
        const hash = open ? `#${settings.openHashKey}=${encodeURIComponent(JSON.stringify(open))}` : "";
        await scope.clients.openWindow(`/${hash}`);
      }),
    );
  });
}

export function phoneServiceWorkerSource(version: string, fallbackTitle: string): string {
  const settings: WorkerSettings = {
    version,
    openHashKey: PHONE_OPEN_HASH_KEY,
    openMessage: PHONE_OPEN_MESSAGE,
    problemMessage: PHONE_WORKER_PROBLEM_MESSAGE,
    fallbackTitle,
  };
  return `"use strict";\nvar __name = function (target) { return target; };\n(${marionPhoneWorker.toString()})(self, ${JSON.stringify(settings)});\n`;
}
