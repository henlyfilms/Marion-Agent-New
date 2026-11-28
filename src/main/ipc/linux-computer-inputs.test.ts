import { describe, expect, it } from "vitest";
import {
  parseLinuxComputerAgent,
  parseLinuxComputerControl,
  parseSetLinuxComputerSettings,
} from "./linux-computer-inputs";

describe("Linux computer IPC inputs", () => {
  it("accepts a safe agent id only", () => {
    expect(parseLinuxComputerAgent({ agentId: "agent-1" })).toEqual({ agentId: "agent-1" });
    for (const agentId of ["", "../x", "a b", 7, "a".repeat(101)])
      expect(() => parseLinuxComputerAgent({ agentId })).toThrow();
  });

  it("needs at least one boolean setting", () => {
    expect(parseSetLinuxComputerSettings({ agentId: "agent-1", alwaysOn: true })).toEqual({
      agentId: "agent-1",
      alwaysOn: true,
    });
    expect(() => parseSetLinuxComputerSettings({ agentId: "agent-1" })).toThrow();
    expect(() => parseSetLinuxComputerSettings({ agentId: "agent-1", enabled: "true" })).toThrow();
  });

  it("keeps only the fields of each control", () => {
    expect(
      parseLinuxComputerControl({
        agentId: "agent-1",
        control: { kind: "click", x: 3, y: 4, button: "right", double: false, command: "rm -rf /" },
      }),
    ).toEqual({ agentId: "agent-1", control: { kind: "click", x: 3, y: 4, button: "right", double: false } });
  });

  it.each([
    { kind: "shell", command: "id" },
    { kind: "click", x: -1, y: 0, button: "left", double: false },
    { kind: "click", x: 1, y: 1, button: "back", double: false },
    { kind: "type", text: "" },
    { kind: "type", text: "x".repeat(4001) },
    { kind: "key", keys: "x".repeat(101) },
    { kind: "scroll", x: 1, y: 1, direction: "left", amount: 1 },
    { kind: "scroll", x: 1, y: 1, direction: "up", amount: 26 },
  ])("refuses the control %j", (control) => {
    expect(() => parseLinuxComputerControl({ agentId: "agent-1", control })).toThrow();
  });
});
