import { describe, expect, it } from "vitest";
import { parseApplyMarionImportInput } from "./marion-import-inputs";

describe("parseApplyMarionImportInput", () => {
  it("accepts a token and known choices", () => {
    expect(parseApplyMarionImportInput({ token: "t-1", normalizations: ["medium-effort", "short-names"] })).toEqual({
      token: "t-1",
      normalizations: ["medium-effort", "short-names"],
    });
    expect(parseApplyMarionImportInput({ token: "t-1", normalizations: [] }).normalizations).toEqual([]);
  });

  it("refuses unknown, repeated or missing choices and a missing token", () => {
    expect(() => parseApplyMarionImportInput({ token: "t-1", normalizations: ["delete-all"] })).toThrow();
    expect(() =>
      parseApplyMarionImportInput({ token: "t-1", normalizations: ["short-names", "short-names"] }),
    ).toThrow();
    expect(() => parseApplyMarionImportInput({ token: "t-1" })).toThrow();
    expect(() => parseApplyMarionImportInput({ normalizations: [] })).toThrow();
    expect(() => parseApplyMarionImportInput({ token: "x".repeat(500), normalizations: [] })).toThrow();
    expect(() => parseApplyMarionImportInput("t-1")).toThrow();
  });
});
