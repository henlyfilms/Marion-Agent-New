import { isDynamicRecord, isNumber } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { app, BrowserWindow, dialog, Menu, Notification, shell, systemPreferences, type WebContents } from "electron";

const logger = createMarionLogger("background-windows");

function packageCheck(): boolean {
  return process.env.MARION_PACKAGE_CHECK === "1" && app.commandLine.hasSwitch("user-data-dir");
}

export function windowsStayInBackground(): boolean {
  if (process.platform !== "darwin") return false;
  return app.isPackaged ? packageCheck() : process.env.MARION_DEV_WINDOW_FOCUS !== "foreground";
}

function replace(target: object, methods: object): void {
  for (const [name, value] of Object.entries(methods)) {
    if (!(name in target)) throw new Error(`Electron has no ${name} to keep in the background.`);
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
  }
}

let focusedWindow: BrowserWindow | null = null;
const focusedPages = new WeakMap<BrowserWindow, WebContents>();
const pageFocus = new WeakMap<WebContents, (focused: boolean) => void>();

function focusedPage(): WebContents | null {
  if (!focusedWindow || focusedWindow.isDestroyed()) return null;
  const page = focusedPages.get(focusedWindow);
  return page && !page.isDestroyed() ? page : focusedWindow.webContents;
}

function moveFocus(window: BrowserWindow | null, page?: WebContents): void {
  const previousWindow = focusedWindow;
  const previousPage = focusedPage();
  if (window && page) focusedPages.set(window, page);
  focusedWindow = window;
  const nextPage = focusedPage();
  if (previousPage && previousPage !== nextPage) {
    pageFocus.get(previousPage)?.(false);
    previousPage.emit("blur");
  }
  if (previousWindow !== window) {
    if (previousWindow && !previousWindow.isDestroyed()) previousWindow.emit("blur", {});
    if (window && focusedWindow === window) window.emit("focus", {});
  }
  if (nextPage && previousPage !== nextPage && focusedPage() === nextPage) {
    pageFocus.get(nextPage)?.(true);
    nextPage.emit("focus");
  }
}

function keepPageUnseen(page: WebContents): void {
  const pageDebugger = page.debugger;
  const attach = pageDebugger.attach.bind(pageDebugger);
  const detach = pageDebugger.detach.bind(pageDebugger);
  const isAttached = pageDebugger.isAttached.bind(pageDebugger);
  let held = false;
  let session = 0;
  const showFocus = (focused: boolean) => {
    if (page.isDestroyed()) return;
    if (!focused && held) {
      held = false;
      detach();
      return;
    }
    if (!focused || isAttached()) return;
    attach("1.3");
    held = true;
    session += 1;
    const current = session;
    pageDebugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }).catch((error: unknown) => {
      if (held && current === session) logger.warn("Background mode could not give a page its focus.", { error });
    });
  };
  pageFocus.set(page, showFocus);
  pageDebugger.on("detach", () => {
    session += 1;
    held = false;
  });
  replace(pageDebugger, {
    attach(version?: string) {
      if (held) held = false;
      else attach(version);
    },
    detach() {
      detach();
      if (focusedPage() === page) showFocus(true);
    },
    isAttached: () => isAttached() && !held,
  });
  const takeFocus = () => {
    const window = BrowserWindow.fromWebContents(page);
    if (window?.isVisible()) moveFocus(window, page);
    else if (window) focusedPages.set(window, page);
  };
  replace(page, {
    focus: takeFocus,
    isFocused: () => focusedPage() === page,
    openDevTools: () => undefined,
  });
  const takeFocusAfterCommit = () => {
    const window = BrowserWindow.fromWebContents(page);
    if (window && window === focusedWindow) moveFocus(window, page);
  };
  page.on("did-navigate", takeFocusAfterCommit);
  page.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
    if (isMainFrame) takeFocusAfterCommit();
  });
}

function keepWindowUnseen(window: BrowserWindow): void {
  const showInactive = window.showInactive.bind(window);
  const hide = window.hide.bind(window);
  const draw = () => {
    if (!window.isVisible()) showInactive();
  };
  if (window.isVisible()) logger.error("A window was created with show on. Background mode needs show: false.");
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
  window.setHiddenInMissionControl(true);
  window.setFullScreenable(false);
  replace(window, {
    show() {
      draw();
      moveFocus(window);
    },
    showInactive: draw,
    restore: draw,
    maximize: draw,
    focus() {
      if (window.isVisible()) moveFocus(window);
    },
    blur() {
      if (focusedWindow === window) moveFocus(null);
    },
    hide() {
      hide();
      if (focusedWindow === window) moveFocus(null);
    },
    isFocused: () => focusedWindow === window && window.isVisible(),
    minimize: () => undefined,
    moveTop: () => undefined,
    setFullScreen: () => undefined,
    setSimpleFullScreen: () => undefined,
    flashFrame: () => undefined,
    setOpacity: () => undefined,
    setIgnoreMouseEvents: () => undefined,
  });
  window.once("closed", () => {
    if (focusedWindow === window) focusedWindow = null;
  });
}

function optionsOf(values: readonly unknown[]) {
  const last = values.at(-1);
  return isDynamicRecord(last) ? last : {};
}

function keepDialogsClosed(): void {
  const note = (kind: string, values: readonly unknown[]) => {
    const { title, message } = optionsOf(values);
    logger.info(`Background mode did not show a ${kind}.`, { text: String(message ?? title ?? "") });
  };
  const answer = (values: readonly unknown[]) => {
    const { buttons, cancelId } = optionsOf(values);
    if (isNumber(cancelId)) return cancelId;
    return Array.isArray(buttons) ? Math.max(0, buttons.length - 1) : 0;
  };
  replace(dialog, {
    showMessageBox: (...values: unknown[]) => {
      note("message", values);
      return Promise.resolve({ response: answer(values), checkboxChecked: false });
    },
  });
  replace(dialog, {
    showMessageBoxSync: (...values: unknown[]) => {
      note("message", values);
      return answer(values);
    },
  });
  replace(dialog, {
    showOpenDialog: (...values: unknown[]) => {
      note("file dialog", values);
      return Promise.resolve({ canceled: true, filePaths: [] });
    },
  });
  replace(dialog, {
    showOpenDialogSync: (...values: unknown[]) => {
      note("file dialog", values);
      return undefined;
    },
  });
  replace(dialog, {
    showSaveDialog: (...values: unknown[]) => {
      note("file dialog", values);
      return Promise.resolve({ canceled: true, filePath: "" });
    },
  });
  replace(dialog, {
    showSaveDialogSync: (...values: unknown[]) => {
      note("file dialog", values);
      return "";
    },
  });
  replace(dialog, {
    showErrorBox: (title: unknown, content: unknown) => {
      logger.error(`Background mode did not show an error box. ${String(title)}`, { text: String(content) });
    },
  });
}

function keepOtherAppsClosed(): void {
  replace(shell, {
    openExternal: () => {
      logger.info("Background mode did not open a link in another app.");
      return Promise.resolve();
    },
  });
  replace(shell, {
    openPath: () => {
      logger.info("Background mode did not open a file in another app.");
      return Promise.resolve("");
    },
  });
  replace(shell, {
    showItemInFolder: () => {
      logger.info("Background mode did not open Finder.");
    },
  });
}

function keepSystemPromptsClosed(): void {
  const isTrusted = systemPreferences.isTrustedAccessibilityClient.bind(systemPreferences);
  replace(systemPreferences, {
    askForMediaAccess: (media: "microphone" | "camera") =>
      Promise.resolve(systemPreferences.getMediaAccessStatus(media) === "granted"),
    isTrustedAccessibilityClient: () => isTrusted(false),
  });
}

function keepApplicationInBackground(): void {
  systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true });
  app.setActivationPolicy("accessory");
  replace(app, { setActivationPolicy: () => undefined, focus: () => undefined, show: () => undefined });
  const { dock } = app;
  if (!dock) return;
  dock.hide();
  replace(dock, { show: () => Promise.resolve(), bounce: () => -1 });
}

let installed = false;

export function keepInBackground(): void {
  if (installed || !windowsStayInBackground()) return;
  installed = true;
  keepApplicationInBackground();
  app.on("web-contents-created", (_event, page) => keepPageUnseen(page));
  app.on("browser-window-created", (_event, window) => keepWindowUnseen(window));
  keepDialogsClosed();
  keepOtherAppsClosed();
  keepSystemPromptsClosed();
  replace(Menu.prototype, { popup: () => undefined });
  replace(Notification.prototype, {
    show(this: Notification) {
      this.emit("show", {});
    },
  });
}
