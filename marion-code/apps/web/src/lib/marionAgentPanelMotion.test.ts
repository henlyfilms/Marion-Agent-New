import { describe, expect, it } from "vitest";
import { claimEmbeddedPanelMotionDefault } from "./marionAgentPanelMotion";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    values,
  };
}

describe("claimEmbeddedPanelMotionDefault", () => {
  it("turns panel motion on once when it is off", () => {
    const storage = memoryStorage();
    expect(claimEmbeddedPanelMotionDefault(0, storage)).toBe(true);
    expect(claimEmbeddedPanelMotionDefault(0, storage)).toBe(false);
  });

  it("keeps a duration that the owner already chose", () => {
    const storage = memoryStorage();
    expect(claimEmbeddedPanelMotionDefault(150, storage)).toBe(false);
    expect(claimEmbeddedPanelMotionDefault(0, storage)).toBe(false);
  });

  it("does nothing when storage fails", () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {},
    };
    expect(claimEmbeddedPanelMotionDefault(0, storage)).toBe(false);
  });
});
