import {
  IPC_ENDPOINTS,
  LOCAL_SERVER_ID,
  type NotificationOpenedEvent,
  PHONE_ALERTS_CHANGED_EVENT,
  PHONE_ENABLE_ALERTS_EVENT,
  type PhoneDeepLink,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { UI_MODE_STORAGE_KEY } from "@marion/contracts/ui-mode";
import { type AppTextKey, translateFor } from "@marion/i18n";
import { PHONE_SHELL_STYLES } from "./phone-styles";
import { type PhoneConnectionState, phoneTransport } from "./transport";

const OPEN_HASH_KEY = "marion-open";
const OPEN_MESSAGE = "marion:open-alert";
const WORKER_PROBLEM_MESSAGE = "marion:worker-problem";
const INSTALL_LATER_KEY = "marion:phone-install-later";
const NOTIFY_LATER_KEY = "marion:phone-notify-later";
const LATER_MS = 3 * 24 * 60 * 60_000;
const HIDDEN_REFRESH_MS = 15_000;
const LISTENER_WAIT_MS = 20_000;
const CONNECTION_BANNER_DELAY_MS = 1_200;
const SHEET_EXIT_MS = 280;
const NAVIGATION_MOTION_MS = 480;
const MOBILE_CHAT_CLASS = "simple-shell-mobile-chat";

const t = translateFor("en");

function text(key: AppTextKey): string {
  return t(key);
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  content?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function svg(markup: string, label: string): HTMLElement {
  const wrapper = element("span", "marion-phone-picture");
  wrapper.setAttribute("role", "img");
  wrapper.setAttribute("aria-label", label);
  wrapper.innerHTML = markup;
  return wrapper;
}

const SHARE_PICTURE =
  '<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><rect x="1" y="1" width="38" height="38" rx="10" fill="none" stroke="currentColor" stroke-opacity=".25"/><path d="M20 9v15M14.5 14.5 20 9l5.5 5.5M14 19h-2.5v12.5h17V19H26" fill="none" stroke="#6ea1ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const ADD_PICTURE =
  '<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><rect x="1" y="1" width="38" height="38" rx="10" fill="none" stroke="currentColor" stroke-opacity=".25"/><rect x="10" y="10" width="20" height="20" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 15v10M15 20h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const OPEN_PICTURE =
  '<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><rect x="1" y="1" width="38" height="38" rx="10" fill="none" stroke="currentColor" stroke-opacity=".25"/><rect x="11" y="11" width="18" height="18" rx="5" fill="#2f6fed"/><path d="M16 23.5 20 15l4 8.5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function isStandalone(): boolean {
  const legacy = "standalone" in navigator && navigator.standalone === true;
  return legacy || matchMedia("(display-mode: standalone)").matches;
}

function isIosSafari(): boolean {
  const agent = navigator.userAgent;
  const touchMac = /Macintosh/u.test(agent) && navigator.maxTouchPoints > 1;
  return (/iPhone|iPad|iPod/u.test(agent) || touchMac) && !/CriOS|FxiOS|EdgiOS/u.test(agent);
}

function laterActive(key: string): boolean {
  const saved = Number(localStorage.getItem(key) ?? "0");
  return Number.isFinite(saved) && Date.now() - saved < LATER_MS;
}

function deepLinkFrom(value: unknown): PhoneDeepLink | null {
  if (!isDynamicRecord(value) || typeof value.agentId !== "string") return null;
  const threadId = typeof value.threadId === "string" ? value.threadId : null;
  return typeof value.channelId === "string"
    ? { agentId: value.agentId, threadId, channelId: value.channelId }
    : { agentId: value.agentId, threadId };
}

function openDeepLink(link: PhoneDeepLink): void {
  const channel = IPC_ENDPOINTS.notifications.opened.channel;
  const event: NotificationOpenedEvent = { serverId: LOCAL_SERVER_ID, ...link };
  const started = Date.now();
  const tryOpen = () => {
    if (phoneTransport.hasListener(channel)) {
      phoneTransport.emitLocal(channel, [event]);
      return;
    }
    if (Date.now() - started < LISTENER_WAIT_MS) window.setTimeout(tryOpen, 100);
  };
  tryOpen();
}

function readHashDeepLink(): PhoneDeepLink | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const raw = params.get(OPEN_HASH_KEY);
  if (raw === null) return null;
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  try {
    return deepLinkFrom(JSON.parse(raw));
  } catch (error) {
    phoneTransport.report("The alert link could not be read", error);
    return null;
  }
}

function removeAfterExit(element: HTMLElement): void {
  const ends = element.getAnimations({ subtree: true }).map((animation) => {
    const timing = animation.effect?.getComputedTiming();
    const end = Number(timing?.endTime ?? 0);
    return Number.isFinite(end) ? end - Number(timing?.localTime ?? 0) : 0;
  });
  window.setTimeout(() => element.remove(), ends.length === 0 ? SHEET_EXIT_MS : Math.max(0, ...ends));
}

function closeSheet(sheet: HTMLElement): void {
  sheet.classList.add("is-closing");
  removeAfterExit(sheet);
}

function sheetShell(labelKey: AppTextKey): { sheet: HTMLElement; panel: HTMLElement } {
  const sheet = element("div", "marion-phone-sheet");
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", text(labelKey));
  const panel = element("div", "marion-phone-sheet-panel");
  panel.append(element("span", "marion-phone-sheet-grabber"));
  sheet.append(element("div", "marion-phone-sheet-scrim"), panel);
  return { sheet, panel };
}

function showInstallGuide(): void {
  const { sheet, panel } = sheetShell("webClient.phone.install.title");
  panel.append(
    element("h2", "marion-phone-sheet-title", text("webClient.phone.install.title")),
    element("p", "marion-phone-sheet-body", text("webClient.phone.install.intro")),
  );
  const steps = element("ol", "marion-phone-steps");
  const rows: [string, AppTextKey, AppTextKey][] = [
    [SHARE_PICTURE, "webClient.phone.install.shareLabel", "webClient.phone.install.stepShare"],
    [ADD_PICTURE, "webClient.phone.install.addLabel", "webClient.phone.install.stepAdd"],
    [OPEN_PICTURE, "webClient.phone.install.title", "webClient.phone.install.stepOpen"],
  ];
  for (const [picture, label, step] of rows) {
    const row = element("li", "marion-phone-step");
    row.append(svg(picture, text(label)), element("span", "marion-phone-step-text", text(step)));
    steps.append(row);
  }
  const later = element("button", "marion-phone-button is-quiet", text("webClient.phone.install.later"));
  later.type = "button";
  later.addEventListener("click", () => {
    localStorage.setItem(INSTALL_LATER_KEY, String(Date.now()));
    closeSheet(sheet);
  });
  panel.append(steps, later);
  document.body.append(sheet);
}

async function currentRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  } catch (error) {
    phoneTransport.report("The offline helper could not start", error);
    return null;
  }
}

function urlBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value
    .replace(/-/gu, "+")
    .replace(/_/gu, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function subscribe(registration: ServiceWorkerRegistration): Promise<void> {
  const key = await phoneTransport.call(IPC_ENDPOINTS.phoneAccess.pushKey.channel, undefined);
  if (!isDynamicRecord(key) || typeof key.publicKey !== "string") throw new Error("The push key is missing.");
  const applicationServerKey = urlBase64ToBytes(key.publicKey);
  let subscription = await registration.pushManager.getSubscription();
  const currentKey = subscription?.options.applicationServerKey;
  if (subscription && currentKey) {
    const current = new Uint8Array(currentKey);
    const same =
      current.length === applicationServerKey.length &&
      current.every((byte, index) => byte === applicationServerKey[index]);
    if (!same) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  const json = subscription.toJSON();
  await phoneTransport.call(IPC_ENDPOINTS.phoneAccess.pushSubscribe.channel, {
    endpoint: json.endpoint ?? subscription.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
  });
}

function toast(message: string): void {
  const note = element("div", "marion-phone-toast", message);
  note.setAttribute("role", "status");
  document.body.append(note);
  window.setTimeout(() => {
    note.classList.add("is-leaving");
    removeAfterExit(note);
  }, 3_200);
}

async function enableAlerts(registration: ServiceWorkerRegistration): Promise<void> {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      toast(text("webClient.phone.notify.denied"));
      return;
    }
    await subscribe(registration);
    toast(text("webClient.phone.notify.done"));
  } catch (error) {
    phoneTransport.report("Alerts could not be turned on", error);
    toast(text("webClient.phone.notify.failed"));
  } finally {
    window.dispatchEvent(new Event(PHONE_ALERTS_CHANGED_EVENT));
  }
}

function showNotifyPrompt(registration: ServiceWorkerRegistration): void {
  const { sheet, panel } = sheetShell("webClient.phone.notify.title");
  panel.append(
    element("h2", "marion-phone-sheet-title", text("webClient.phone.notify.title")),
    element("p", "marion-phone-sheet-body", text("webClient.phone.notify.body")),
  );
  const allow = element("button", "marion-phone-button is-primary", text("webClient.phone.notify.allow"));
  allow.type = "button";
  const later = element("button", "marion-phone-button is-quiet", text("webClient.phone.notify.later"));
  later.type = "button";
  allow.addEventListener("click", () => {
    allow.disabled = true;
    void enableAlerts(registration).finally(() => closeSheet(sheet));
  });
  later.addEventListener("click", () => {
    localStorage.setItem(NOTIFY_LATER_KEY, String(Date.now()));
    closeSheet(sheet);
  });
  panel.append(allow, later);
  document.body.append(sheet);
}

function installConnectionBanner(): void {
  const banner = element("div", "marion-phone-connection");
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");
  document.body.append(banner);
  let timer = 0;
  const render = (state: PhoneConnectionState) => {
    window.clearTimeout(timer);
    if (state === "online" || state === "connecting") {
      banner.classList.remove("is-visible");
      return;
    }
    timer = window.setTimeout(() => {
      banner.textContent = text(
        state === "offline" ? "webClient.phone.connection.offline" : "webClient.phone.connection.catchingUp",
      );
      banner.classList.add("is-visible");
    }, CONNECTION_BANNER_DELAY_MS);
  };
  phoneTransport.onState(render);
}

function installViewport(): void {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  const update = () => {
    const height = viewport ? viewport.height : window.innerHeight;
    const inset = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
    root.style.setProperty("--marion-phone-viewport-height", `${Math.round(height)}px`);
    root.style.setProperty("--marion-phone-keyboard-inset", `${Math.round(inset)}px`);
    root.toggleAttribute("data-marion-phone-keyboard", inset > 80);
  };
  update();
  viewport?.addEventListener("resize", update, { passive: true });
  viewport?.addEventListener("scroll", update, { passive: true });
  window.addEventListener("orientationchange", update, { passive: true });
}

function installWakeRefresh(): void {
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      return;
    }
    if (hiddenAt !== 0 && Date.now() - hiddenAt > HIDDEN_REFRESH_MS) phoneTransport.refresh();
    else phoneTransport.reconnectNow();
  });
  window.addEventListener("online", () => phoneTransport.reconnectNow());
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) phoneTransport.refresh();
  });
}

async function installAlerts(): Promise<void> {
  const registration = await currentRegistration();
  if (!registration) return;
  navigator.serviceWorker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (!isDynamicRecord(data)) return;
    if (data.type === WORKER_PROBLEM_MESSAGE && typeof data.text === "string") {
      phoneTransport.report("The offline helper reported a problem", data.text);
      return;
    }
    if (data.type !== OPEN_MESSAGE) return;
    const link = deepLinkFrom(data.open);
    if (link) openDeepLink(link);
  });
  if (!isStandalone() || !("PushManager" in window) || !("Notification" in window)) return;
  window.addEventListener(PHONE_ENABLE_ALERTS_EVENT, () => void enableAlerts(registration));
  await navigator.serviceWorker.ready;
  if (Notification.permission === "granted") {
    await subscribe(registration).catch((error: unknown) =>
      phoneTransport.report("Alerts could not be renewed", error),
    );
    return;
  }
  if (Notification.permission === "default" && !laterActive(NOTIFY_LATER_KEY)) showNotifyPrompt(registration);
}

function installNavigationMotion(): void {
  const root = document.documentElement;
  const host = document.getElementById("root");
  if (!host) return;
  let timer = 0;
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains("simple-shell")) continue;
      const wasOpen = (record.oldValue ?? "").split(/\s+/u).includes(MOBILE_CHAT_CLASS);
      const isOpen = target.classList.contains(MOBILE_CHAT_CLASS);
      if (wasOpen === isOpen) continue;
      window.clearTimeout(timer);
      root.setAttribute("data-marion-phone-nav", isOpen ? "push" : "pop");
      timer = window.setTimeout(() => root.removeAttribute("data-marion-phone-nav"), NAVIGATION_MOTION_MS);
    }
  });
  observer.observe(host, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
}

function startInSimpleMode(): void {
  try {
    if (localStorage.getItem(UI_MODE_STORAGE_KEY) === null) localStorage.setItem(UI_MODE_STORAGE_KEY, "simple");
  } catch (error) {
    phoneTransport.report("The phone layout choice could not be saved", error);
  }
}

export function installPhoneShell(): void {
  startInSimpleMode();
  const style = document.createElement("style");
  style.dataset.marionPhone = "";
  style.textContent = PHONE_SHELL_STYLES;
  document.head.append(style);
  installViewport();
  installWakeRefresh();
  const start = () => {
    installConnectionBanner();
    const link = readHashDeepLink();
    if (link) openDeepLink(link);
    if (isIosSafari() && !isStandalone() && !laterActive(INSTALL_LATER_KEY)) showInstallGuide();
    installNavigationMotion();
    void installAlerts().catch((error: unknown) => phoneTransport.report("Alerts are not ready", error));
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
}
