import { describe, expect, it } from "vitest";
import { isMarionAgentAppearance, marionAgentColorMode } from "./marionAgentAppearance";

describe("marionAgentAppearance", () => {
  it("accepts only the host appearances", () => {
    expect(isMarionAgentAppearance("light")).toBe(true);
    expect(isMarionAgentAppearance("soft")).toBe(true);
    expect(isMarionAgentAppearance("dark")).toBe(true);
    expect(isMarionAgentAppearance("system")).toBe(false);
    expect(isMarionAgentAppearance(undefined)).toBe(false);
  });

  it("maps soft to the light color mode", () => {
    expect(marionAgentColorMode("soft")).toBe("light");
    expect(marionAgentColorMode("light")).toBe("light");
    expect(marionAgentColorMode("dark")).toBe("dark");
  });
});
