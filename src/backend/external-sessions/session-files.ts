import { existsSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

export async function fileStamp(path: string): Promise<FileStamp | null> {
  try {
    const { mtimeMs, size } = await stat(path);
    return { mtimeMs, size };
  } catch {
    return null;
  }
}

export function stampText(stamp: FileStamp | null): string {
  return stamp ? `${stamp.mtimeMs}:${stamp.size}` : "";
}

export async function databaseStamp(path: string): Promise<string> {
  return (await Promise.all([fileStamp(path), fileStamp(`${path}-wal`)])).map(stampText).join(" ");
}

export async function mapLimited<Item, Result>(
  items: readonly Item[],
  limit: number,
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  for (let start = 0; start < items.length; start += limit)
    results.push(...(await Promise.all(items.slice(start, start + limit).map(work))));
  return results;
}

export async function realFolder(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

export async function readHead(path: string, bytes: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await file.read(buffer, 0, bytes, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function readTailLines(path: string, bytes: number): Promise<{ lines: string[]; whole: boolean }> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
    if (start > 0) lines.shift();
    return { lines, whole: start === 0 };
  } finally {
    await file.close();
  }
}

export function jsonRecord(line: string): DynamicRecord | null {
  if (line.length === 0) return null;
  try {
    const value = JSON.parse(line);
    return isDynamicRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function readRows(path: string, sql: string, ...values: SQLInputValue[]): DynamicRecord[] {
  try {
    return queryRows(path, sql, values);
  } catch (error) {
    if (existsSync(`${path}-wal`)) throw error;
    const unchanging = pathToFileURL(path);
    unchanging.searchParams.set("immutable", "1");
    return queryRows(unchanging, sql, values);
  }
}

function queryRows(path: string | URL, sql: string, values: readonly SQLInputValue[]): DynamicRecord[] {
  const database = new DatabaseSync(path, { readOnly: true, timeout: 500 });
  try {
    return database
      .prepare(sql)
      .all(...values)
      .filter(isDynamicRecord);
  } finally {
    database.close();
  }
}

export function textOf(value: unknown): string | null {
  return isString(value) && value.trim().length > 0 ? value : null;
}

export function oneLine(value: string, limit: number): string {
  const text = value.replace(/\s+/gu, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
