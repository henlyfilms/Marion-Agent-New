import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isPageAllowedInUiMode,
  parseUiMode,
  readUiMode,
  runUiModeTransition,
  UI_MODE_STORAGE_KEY,
  UI_MODE_TRANSITION_TYPE,
  type UiModeTransitionHost,
  writeUiMode,
} from "./ui-mode";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("Simple vs Advanced UI mode", () => {
  it("defaults to advanced and persists simple/advanced cleanly", () => {
    const store = memoryStorage();
    expect(readUiMode(store)).toBe("advanced");
    expect(parseUiMode("unknown")).toBe("advanced");
    expect(parseUiMode("simple")).toBe("simple");

    writeUiMode("simple", store);
    expect(store.getItem(UI_MODE_STORAGE_KEY)).toBe("simple");
    expect(readUiMode(store)).toBe("simple");

    writeUiMode("advanced", store);
    expect(readUiMode(store)).toBe("advanced");
  });

  it("allows core pages in Simple mode and blocks Advanced-only pages so navigation redirects", () => {
    expect(isPageAllowedInUiMode("agents", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("tasks", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("sessions", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("usage", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("stats", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("settings", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("server-settings", "simple")).toBe(true);

    expect(isPageAllowedInUiMode("workflows", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("crm", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("library", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("schedule", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("marketplace", "simple")).toBe(false);

    expect(isPageAllowedInUiMode("workflows", "advanced")).toBe(true);
    expect(isPageAllowedInUiMode("crm", "advanced")).toBe(true);
  });
});

describe("Simple <-> Advanced mode transition", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function viewTransitionHost(visibilityState: DocumentVisibilityState = "visible") {
    const calls: string[][] = [];
    const host: UiModeTransitionHost = {
      visibilityState,
      startViewTransition(options) {
        calls.push(options.types);
        options.update();
        return { ready: Promise.resolve() };
      },
    };
    return { host, calls };
  }

  it("swaps the mode inside a typed ui-mode-swap view transition", () => {
    const { host, calls } = viewTransitionHost();
    const apply = vi.fn();
    runUiModeTransition(apply, host);
    expect(calls).toEqual([[UI_MODE_TRANSITION_TYPE]]);
    expect(UI_MODE_TRANSITION_TYPE).toBe("ui-mode-swap");
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("swaps at once without the View Transitions API or in a hidden window", () => {
    const apply = vi.fn();
    runUiModeTransition(apply, { visibilityState: "visible" });
    const hidden = viewTransitionHost("hidden");
    runUiModeTransition(apply, hidden.host);
    expect(hidden.calls).toHaveLength(0);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("swaps at once when the owner asks for reduced motion", () => {
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query.includes("reduce") }) });
    const { host, calls } = viewTransitionHost();
    const apply = vi.fn();
    runUiModeTransition(apply, host);
    expect(calls).toHaveLength(0);
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
