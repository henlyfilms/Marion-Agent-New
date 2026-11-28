// @vitest-environment node

import { describe, expect, it } from "vitest";
import { decodeConnectivityNotice, decodeMarionLifeState, decodeMarionLifeTestResult } from "./marion-life-decoding";

const STATE = {
  hasKey: true,
  enabled: true,
  outboxEnabled: false,
  heartbeatEnabled: false,
  heartbeatAvailable: false,
  endpoint: "https://marionberry.app/api/mcp",
  outbox: { pendingSessions: 2, sentSessions: 5, pendingDeleted: 0, sentDeleted: 1, lastError: null, lastSentAt: 1 },
};

describe("decodeMarionLifeState", () => {
  it("keeps a valid state", () => {
    expect(decodeMarionLifeState(STATE)).toEqual(STATE);
  });

  it("drops fields that main does not send, such as a key", () => {
    const decoded = decodeMarionLifeState({ ...STATE, key: "mb_secret" });
    expect(decoded).toEqual(STATE);
    expect(JSON.stringify(decoded)).not.toContain("mb_secret");
  });

  it.each([
    ["a missing flag", { ...STATE, hasKey: undefined }],
    ["a negative count", { ...STATE, outbox: { ...STATE.outbox, pendingSessions: -1 } }],
    ["a fraction count", { ...STATE, outbox: { ...STATE.outbox, sentSessions: 1.5 } }],
    ["an http address", { ...STATE, endpoint: "http://marionberry.app/api/mcp" }],
    ["a long error", { ...STATE, outbox: { ...STATE.outbox, lastError: "x".repeat(501) } }],
  ])("refuses %s", (_name, value) => {
    expect(() => decodeMarionLifeState(value)).toThrow();
  });
});

describe("decodeMarionLifeTestResult", () => {
  it("keeps a result and refuses a bad count", () => {
    expect(decodeMarionLifeTestResult({ ok: true, toolCount: 9, error: null })).toEqual({
      ok: true,
      toolCount: 9,
      error: null,
    });
    expect(() => decodeMarionLifeTestResult({ ok: true, toolCount: "9", error: null })).toThrow();
  });
});

describe("decodeConnectivityNotice", () => {
  it("keeps a notice and refuses an unknown kind", () => {
    const notice = { kind: "recovered", outageId: "o-1", at: 10, downForMs: 5 };
    expect(decodeConnectivityNotice(notice)).toEqual(notice);
    expect(() => decodeConnectivityNotice({ ...notice, kind: "panic" })).toThrow();
    expect(() => decodeConnectivityNotice({ ...notice, outageId: "x".repeat(101) })).toThrow();
  });
});
