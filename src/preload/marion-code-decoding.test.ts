import { describe, expect, it } from "vitest";
import { decodeMarionCodeStatus } from "./marion-code-decoding";

describe("decodeMarionCodeStatus", () => {
  it("accepts valid loopback Marion Code URLs", () => {
    expect(
      decodeMarionCodeStatus({
        state: "ready",
        url: "http://127.0.0.1:41234/?embedded=marion-agent#token=abc123",
        error: null,
      }),
    ).toEqual({
      state: "ready",
      url: "http://127.0.0.1:41234/?embedded=marion-agent#token=abc123",
      error: null,
    });
  });

  it("rejects non-loopback or non-http URLs at the preload trust boundary", () => {
    for (const url of [
      "https://evil.example.com/",
      "http://localhost:3773/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://192.168.1.5:3773/",
      "not a url",
    ]) {
      expect(() =>
        decodeMarionCodeStatus({
          state: "ready",
          url,
          error: null,
        }),
      ).toThrow("Invalid Marion Code address.");
    }
  });

  it("rejects invalid states and malformed payloads", () => {
    expect(() => decodeMarionCodeStatus(null)).toThrow("Invalid Marion Code status.");
    expect(() => decodeMarionCodeStatus({ state: "unknown", url: null, error: null })).toThrow(
      "Invalid Marion Code state.",
    );
    expect(() => decodeMarionCodeStatus({ state: "error", url: null, error: 42 })).toThrow(
      "Invalid Marion Code error.",
    );
  });
});
