import { GMAIL_LIMITS, parseGmailConnectorStatus } from "@marion/contracts/ipc";
import { redactSecrets } from "@marion/logging";
import { describe, expect, it } from "vitest";
import { parseGmailAccountReference, parseGmailAgentsInput, parseGmailConnectInput } from "./gmail-connector-inputs";

describe("Gmail connector input", () => {
  it("strips the spaces of a pasted app password and keeps it out of the log", () => {
    const pasted = "qwer\u00a0tyui opas dfgh";
    expect(parseGmailConnectInput({ address: " ada@gmail.com ", appPassword: pasted, extra: 1 })).toEqual({
      address: "ada@gmail.com",
      appPassword: "qwertyuiopasdfgh",
    });
    expect(redactSecrets(`login ${pasted} qwertyuiopasdfgh`)).not.toMatch(/qwer|dfgh/u);
  });

  it.each([
    null,
    {},
    { address: "ada@gmail.com" },
    { address: 1, appPassword: "x" },
    { address: "ada@gmail.com", appPassword: "x".repeat(GMAIL_LIMITS.appPassword + 1) },
    { address: "a".repeat(GMAIL_LIMITS.address + 1), appPassword: "x" },
  ])("refuses bad connect input %#", (value) => {
    expect(() => parseGmailConnectInput(value)).toThrow();
  });

  it("refuses a bad account reference and a bad agent list", () => {
    expect(parseGmailAccountReference({ accountId: "a" })).toEqual({ accountId: "a" });
    for (const value of [null, {}, { accountId: "" }, { accountId: 4 }])
      expect(() => parseGmailAccountReference(value)).toThrow();
    expect(parseGmailAgentsInput({ agentIds: ["a", "b"] })).toEqual({ agentIds: ["a", "b"] });
    for (const value of [null, {}, { agentIds: "a" }, { agentIds: [1] }, { agentIds: Array(501).fill("a") }])
      expect(() => parseGmailAgentsInput(value)).toThrow();
  });
});

describe("Gmail connector status", () => {
  it("drops unknown fields and refuses a wrong shape", () => {
    const account = { id: "1", address: "ada@gmail.com", state: "connected", checkedAt: null };
    expect(parseGmailConnectorStatus({ accounts: [{ ...account, appPassword: "x" }], agentIds: ["a"] })).toEqual({
      accounts: [account],
      agentIds: ["a"],
    });
    for (const value of [
      null,
      {},
      { accounts: [{ ...account, state: "odd" }], agentIds: [] },
      { accounts: [], agentIds: [1] },
    ])
      expect(parseGmailConnectorStatus(value)).toBeNull();
  });
});
