import { describe, expect, it } from "vitest";
import { effectiveFailoverPolicy, newAgentFailoverPolicy } from "./failover-policy";

describe("effectiveFailoverPolicy", () => {
  it("keeps the app setting for an old bot that chats with the owner", () => {
    expect(effectiveFailoverPolicy({}, "interactive")).toBe("inherit");
  });

  it("holds routine turns of a bot that inherits the app setting", () => {
    expect(effectiveFailoverPolicy({}, "scheduled")).toBe("hold");
    expect(effectiveFailoverPolicy({ failoverPolicy: "inherit" }, "scheduled")).toBe("hold");
  });

  it("uses the bot's own choice for every kind of work", () => {
    for (const work of ["interactive", "scheduled"] as const) {
      expect(effectiveFailoverPolicy({ failoverPolicy: "hold" }, work)).toBe("hold");
      expect(effectiveFailoverPolicy({ failoverPolicy: "backup" }, work)).toBe("backup");
    }
  });
});

describe("newAgentFailoverPolicy", () => {
  it("holds new bots that build and inherits for new reporters", () => {
    expect(newAgentFailoverPolicy(undefined)).toBe("hold");
    expect(newAgentFailoverPolicy("builder")).toBe("hold");
    expect(newAgentFailoverPolicy("builder_reporter")).toBe("hold");
    expect(newAgentFailoverPolicy("reporter")).toBeUndefined();
  });
});
