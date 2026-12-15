import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROUTINE_PRIORITY_FILE, RoutinePriorityStore } from "./routine-priority-store";

const tempDirs: string[] = [];

function priorityPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "marion-routine-priority-test-"));
  tempDirs.push(dir);
  return join(dir, ROUTINE_PRIORITY_FILE);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("RoutinePriorityStore", () => {
  it("keeps low-priority routines across a restart", () => {
    const path = priorityPath();
    const store = new RoutinePriorityStore(path);
    expect(store.lowPriority("routine-a")).toBe(false);
    store.set("routine-a", true);
    store.set("routine-b", true);
    store.set("routine-b", false);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, lowPriority: ["routine-a"] });
    const reopened = new RoutinePriorityStore(path);
    expect(reopened.lowPriority("routine-a")).toBe(true);
    expect(reopened.lowPriority("routine-b")).toBe(false);
    reopened.forget("routine-a");
    expect(new RoutinePriorityStore(path).lowPriority("routine-a")).toBe(false);
  });

  it("does not overwrite a file from a newer version", () => {
    const path = priorityPath();
    const newer = JSON.stringify({ version: 2, lowPriority: ["routine-a"], extra: true });
    writeFileSync(path, newer, "utf8");
    const store = new RoutinePriorityStore(path);
    expect(store.lowPriority("routine-a")).toBe(false);
    expect(() => store.set("routine-a", true)).toThrow();
    expect(readFileSync(path, "utf8")).toBe(newer);
  });

  it("reads a damaged file as normal priority", () => {
    const path = priorityPath();
    writeFileSync(path, "{not json", "utf8");
    expect(new RoutinePriorityStore(path).lowPriority("routine-a")).toBe(false);
  });
});
