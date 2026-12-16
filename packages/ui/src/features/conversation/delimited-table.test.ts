import { describe, expect, it } from "vitest";
import { delimiterForFile, parseDelimitedTable } from "./delimited-table";

describe("delimiterForFile", () => {
  it("finds the delimiter from the file extension", () => {
    expect(delimiterForFile("Launch-Metrics.CSV")).toBe(",");
    expect(delimiterForFile("rows.tsv")).toBe("\t");
    expect(delimiterForFile("rows.tab")).toBe("\t");
    expect(delimiterForFile("notes.txt")).toBeNull();
  });
});

describe("parseDelimitedTable", () => {
  it("reads quoted fields, escaped quotes, CRLF line ends and a BOM", () => {
    const table = parseDelimitedTable('﻿metric,note\r\n"a,b","say ""hi"""\r\nc\r\n', ",", "data.csv");
    expect(table).toEqual({
      sheets: [
        {
          name: "data.csv",
          rows: [
            ["metric", "note"],
            ["a,b", 'say "hi"'],
            ["c", ""],
          ],
        },
      ],
      truncated: false,
    });
  });

  it("reads tab-separated rows and skips empty lines", () => {
    expect(parseDelimitedTable("a\tb\n\n1\t2", "\t", "x.tsv")?.sheets[0]?.rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("returns null for an open quote or empty text", () => {
    expect(parseDelimitedTable('a,"b\n', ",", "x.csv")).toBeNull();
    expect(parseDelimitedTable("\n\n", ",", "x.csv")).toBeNull();
  });
});
