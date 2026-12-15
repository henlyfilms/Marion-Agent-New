import {
  SPREADSHEET_MAX_COLUMNS,
  SPREADSHEET_MAX_ROWS,
  type SpreadsheetData,
} from "@marion/contracts/spreadsheet-workbook";

export function delimiterForFile(name: string): "," | "\t" | null {
  const extension = name.toLowerCase().split(".").pop();
  if (extension === "csv") return ",";
  if (extension === "tsv" || extension === "tab") return "\t";
  return null;
}

export function parseDelimitedTable(source: string, delimiter: "," | "\t", name: string): SpreadsheetData | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let truncated = false;
  const text = source.startsWith("﻿") ? source.slice(1) : source;
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.length > SPREADSHEET_MAX_COLUMNS) {
      truncated = true;
      row = row.slice(0, SPREADSHEET_MAX_COLUMNS);
    }
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    if (rows.length > SPREADSHEET_MAX_ROWS) {
      truncated = true;
      break;
    }
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
    } else field += char;
  }
  if (quoted) return null;
  if (!truncated && (field !== "" || row.length > 0)) endRow();
  if (rows.length === 0) return null;
  const shown = rows.slice(0, SPREADSHEET_MAX_ROWS + 1);
  const width = Math.max(...shown.map((cells) => cells.length));
  return {
    sheets: [{ name, rows: shown.map((cells) => [...cells, ...Array<string>(width - cells.length).fill("")]) }],
    truncated: truncated || rows.length > shown.length,
  };
}
