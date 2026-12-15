// @vitest-environment node

import { describe, expect, it } from "vitest";
import { PAIRING_CODE_LIFETIME_MS, PairingCodes, SHORT_CODE_TRY_LIMIT, shortCodeInput } from "./pairing-codes";

function codesAt(start: number, digits: readonly string[]) {
  let now = start;
  let next = 0;
  const codes = new PairingCodes({
    now: () => now,
    digits: () => {
      const value = digits[next % digits.length] ?? "00000000";
      next += 1;
      return value;
    },
  });
  return {
    codes,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}

describe("short pairing code", () => {
  it("pairs one time with the 8 digits and then shows a new code", () => {
    const { codes } = codesAt(1_000, ["48201937", "11223344"]);
    expect(codes.shortCode().code).toBe("48201937");
    expect(codes.check("4820 1937")).toEqual({ matched: true, shortCodeChanged: true });
    expect(codes.check("48201937").matched).toBe(false);
    expect(codes.shortCode().code).toBe("11223344");
  });

  it("accepts spaces and dashes but nothing else as a short code", () => {
    expect(shortCodeInput(" 4820-1937 ")).toBe("48201937");
    expect(shortCodeInput("4820193")).toBeNull();
    expect(shortCodeInput("4820193a")).toBeNull();
  });

  it("stops working after 10 minutes", () => {
    const { codes, advance } = codesAt(1_000, ["48201937", "55667788"]);
    const shown = codes.shortCode();
    expect(shown.expiresAt).toBe(1_000 + PAIRING_CODE_LIFETIME_MS);
    advance(PAIRING_CODE_LIFETIME_MS);
    expect(codes.check("48201937")).toEqual({ matched: false, shortCodeChanged: true });
    expect(codes.shortCode().code).toBe("55667788");
  });

  it("voids the code after 5 wrong tries, also when the last try is correct", () => {
    const { codes } = codesAt(1_000, ["48201937", "99887766"]);
    codes.shortCode();
    for (let attempt = 1; attempt < SHORT_CODE_TRY_LIMIT; attempt += 1)
      expect(codes.check("00000000")).toEqual({ matched: false, shortCodeChanged: false });
    expect(codes.check("00000001")).toEqual({ matched: false, shortCodeChanged: true });
    expect(codes.check("48201937").matched).toBe(false);
    expect(codes.shortCode().code).toBe("99887766");
  });

  it("never shows the same code again right after a code is voided", () => {
    const { codes, advance } = codesAt(1_000, ["48201937", "48201937", "12345678"]);
    codes.shortCode();
    advance(PAIRING_CODE_LIFETIME_MS);
    expect(codes.shortCode().code).toBe("12345678");
  });

  it("keeps the long link code for the QR code, one use only", () => {
    const { codes } = codesAt(1_000, ["48201937"]);
    codes.shortCode();
    const link = codes.linkCode();
    expect(link.length).toBeGreaterThanOrEqual(24);
    expect(codes.check("not-the-link-code").matched).toBe(false);
    expect(codes.check(link)).toEqual({ matched: true, shortCodeChanged: false });
    expect(codes.check(link).matched).toBe(false);
    expect(codes.check("48201937").matched).toBe(true);
  });

  it("forgets both codes when pairing is reset", () => {
    const { codes } = codesAt(1_000, ["48201937", "31415926"]);
    codes.shortCode();
    const link = codes.linkCode();
    codes.reset();
    expect(codes.check(link).matched).toBe(false);
    expect(codes.check("48201937").matched).toBe(false);
    expect(codes.shortCode().code).toBe("31415926");
  });
});
