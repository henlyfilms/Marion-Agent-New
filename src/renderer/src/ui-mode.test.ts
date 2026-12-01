import { describe, expect, it } from "vitest";
import { isPageAllowedInUiMode, parseUiMode, readUiMode, UI_MODE_STORAGE_KEY, writeUiMode } from "./ui-mode";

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
    expect(isPageAllowedInUiMode("usage", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("settings", "simple")).toBe(true);
    expect(isPageAllowedInUiMode("server-settings", "simple")).toBe(true);

    expect(isPageAllowedInUiMode("workflows", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("crm", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("library", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("stats", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("schedule", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("sessions", "simple")).toBe(false);
    expect(isPageAllowedInUiMode("marketplace", "simple")).toBe(false);

    expect(isPageAllowedInUiMode("workflows", "advanced")).toBe(true);
    expect(isPageAllowedInUiMode("crm", "advanced")).toBe(true);
  });
});
