import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({ app: {}, pages: new Map<object, object>() }));

class FakeDebugger extends EventEmitter {
  attached = false;
  commands: string[] = [];
  attach() {
    if (this.attached) throw new Error("already attached");
    this.attached = true;
  }
  detach() {
    this.attached = false;
    this.emit("detach");
  }
  isAttached() {
    return this.attached;
  }
  sendCommand(method: string) {
    this.commands.push(method);
    return Promise.resolve();
  }
}

class FakePage extends EventEmitter {
  debugger = new FakeDebugger();
  nativeFocus = vi.fn();
  isDestroyed() {
    return false;
  }
  isFocused() {
    return false;
  }
  focus() {
    this.nativeFocus();
  }
  openDevTools() {}
}

class FakeWindow extends EventEmitter {
  webContents = new FakePage();
  native: string[] = [];
  visible = false;
  constructor() {
    super();
    electron.pages.set(this.webContents, this);
  }
  isDestroyed() {
    return false;
  }
  isVisible() {
    return this.visible;
  }
  isFocused() {
    return false;
  }
  showInactive() {
    this.native.push("showInactive");
    this.visible = true;
  }
  hide() {
    this.native.push("hide");
    this.visible = false;
  }
}
const nativeCalls = {
  show: "show",
  restore: "restore",
  maximize: "maximize",
  focus: "focus",
  blur: "blur",
  minimize: "minimize",
  moveTop: "moveTop",
  setFullScreen: "setFullScreen",
  setSimpleFullScreen: "setSimpleFullScreen",
  flashFrame: "flashFrame",
  setOpacity: "setOpacity",
  setIgnoreMouseEvents: "setIgnoreMouseEvents",
  setHiddenInMissionControl: "setHiddenInMissionControl",
  setFullScreenable: "setFullScreenable",
};
for (const name of Object.values(nativeCalls)) {
  Object.defineProperty(FakeWindow.prototype, name, {
    configurable: true,
    writable: true,
    value(this: FakeWindow, ...values: unknown[]) {
      this.native.push([name, ...values].join(" "));
    },
  });
}

function fakeElectron(packaged: boolean, ownProfile: boolean) {
  const native = {
    policy: vi.fn(),
    defaults: vi.fn(),
    focus: vi.fn(),
    dockHide: vi.fn(),
    dockShow: vi.fn(),
    openExternal: vi.fn(),
  };
  const app = Object.assign(new EventEmitter(), {
    isPackaged: packaged,
    commandLine: { hasSwitch: (name: string) => ownProfile && name === "user-data-dir" },
    setActivationPolicy: native.policy,
    focus: native.focus,
    show: vi.fn(),
    dock: { hide: native.dockHide, show: native.dockShow, bounce: vi.fn() },
  });
  const dialogs = [
    "showMessageBox",
    "showMessageBoxSync",
    "showOpenDialog",
    "showOpenDialogSync",
    "showSaveDialog",
    "showSaveDialogSync",
    "showErrorBox",
  ];
  const dialog = Object.fromEntries(dialogs.map((name) => [name, vi.fn()]));
  vi.doMock("electron", () => ({
    app,
    dialog,
    shell: { openExternal: native.openExternal, openPath: vi.fn(), showItemInFolder: vi.fn() },
    systemPreferences: {
      askForMediaAccess: vi.fn(),
      getMediaAccessStatus: () => "denied",
      isTrustedAccessibilityClient: vi.fn(() => false),
      registerDefaults: native.defaults,
    },
    BrowserWindow: { fromWebContents: (page: object) => electron.pages.get(page) ?? null },
    Menu: class {
      popup() {}
    },
    Notification: class {
      show() {}
    },
  }));
  return { app, dialog, native };
}

async function start(packaged = false, ownProfile = false) {
  vi.resetModules();
  const fake = fakeElectron(packaged, ownProfile);
  const { keepInBackground } = await import("./background-windows");
  keepInBackground();
  const createWindow = () => {
    const window = new FakeWindow();
    fake.app.emit("web-contents-created", {}, window.webContents);
    fake.app.emit("browser-window-created", {}, window);
    return window;
  };
  return { ...fake, createWindow };
}

interface Controls {
  show(): void;
  focus(): void;
  moveTop(): void;
  restore(): void;
  setOpacity(value: number): void;
}
const controls = (window: FakeWindow): Controls => Object.assign(window);

describe("background windows", () => {
  const { platform } = process;
  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    vi.stubEnv("MARION_DEV_WINDOW_FOCUS", undefined);
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    vi.unstubAllEnvs();
    vi.doUnmock("electron");
  });

  it("starts without a Dock icon and ignores a later request for one", async () => {
    const { app, native } = await start();
    expect(native.policy).toHaveBeenCalledExactlyOnceWith("accessory");
    expect(native.dockHide).toHaveBeenCalledOnce();
    app.setActivationPolicy("regular");
    app.focus({ steal: true });
    await app.dock.show();
    expect(native.policy).toHaveBeenCalledOnce();
    expect(native.focus).not.toHaveBeenCalled();
    expect(native.dockShow).not.toHaveBeenCalled();
  });

  it("keeps macOS from asking to reopen windows after a hard stop", async () => {
    const { native } = await start();
    expect(native.defaults).toHaveBeenCalledExactlyOnceWith({ ApplePersistenceIgnoreState: true });
  });

  it("draws a shown window unseen and never activates it", async () => {
    const { createWindow } = await start();
    const window = createWindow();
    controls(window).show();
    controls(window).focus();
    controls(window).moveTop();
    controls(window).restore();
    controls(window).setOpacity(1);
    expect(window.native).toEqual([
      "setOpacity 0",
      "setIgnoreMouseEvents true",
      "setHiddenInMissionControl true",
      "setFullScreenable false",
      "showInactive",
    ]);
  });

  it("moves focus between windows and pages without the focus of macOS", async () => {
    const { createWindow } = await start();
    const first = createWindow();
    const second = createWindow();
    const events: string[] = [];
    first.on("focus", () => events.push("first focus"));
    first.on("blur", () => events.push("first blur"));
    second.on("focus", () => events.push("second focus"));
    controls(first).show();
    first.webContents.focus();
    expect(first.isFocused()).toBe(true);
    expect(first.webContents.isFocused()).toBe(true);
    expect(first.webContents.debugger.commands).toEqual(["Emulation.setFocusEmulationEnabled"]);
    controls(second).show();
    expect(first.isFocused()).toBe(false);
    expect(first.webContents.isFocused()).toBe(false);
    expect(second.webContents.isFocused()).toBe(true);
    expect(events).toEqual(["first focus", "first blur", "second focus"]);
    expect(first.webContents.nativeFocus).not.toHaveBeenCalled();
    expect(first.webContents.debugger.attached).toBe(false);
  });

  it("lets other code attach the debugger of a focused page", async () => {
    const { createWindow } = await start();
    const window = createWindow();
    controls(window).show();
    const pageDebugger = window.webContents.debugger;
    expect(pageDebugger.attached).toBe(true);
    expect(pageDebugger.isAttached()).toBe(false);
    pageDebugger.attach();
    expect(pageDebugger.isAttached()).toBe(true);
    pageDebugger.detach();
    expect(pageDebugger.isAttached()).toBe(false);
    expect(pageDebugger.attached).toBe(true);
  });

  it("cancels dialogs and opens no other app", async () => {
    const { dialog, native } = await start();
    await expect(dialog.showMessageBox?.({ message: "Delete?", buttons: ["Delete", "Cancel"] })).resolves.toEqual({
      response: 1,
      checkboxChecked: false,
    });
    await expect(dialog.showOpenDialog?.({})).resolves.toEqual({ canceled: true, filePaths: [] });
    const { shell } = await import("electron");
    await shell.openExternal("https://example.com");
    expect(native.openExternal).not.toHaveBeenCalled();
  });

  it("changes nothing in the installed app", async () => {
    const { native } = await start(true);
    expect(native.policy).not.toHaveBeenCalled();
  });

  it("hides the packaged app only in a package check with its own profile", async () => {
    vi.stubEnv("MARION_PACKAGE_CHECK", "1");
    const live = await start(true);
    expect(live.native.policy).not.toHaveBeenCalled();
    const check = await start(true, true);
    expect(check.native.policy).toHaveBeenCalledExactlyOnceWith("accessory");
  });

  it("changes nothing in a foreground run", async () => {
    vi.stubEnv("MARION_DEV_WINDOW_FOCUS", "foreground");
    const { native } = await start();
    expect(native.policy).not.toHaveBeenCalled();
  });
});
