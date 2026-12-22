import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeExternalSessions } from "./claude-external-sessions";
import { withListedParents } from "./external-session-source";

const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const HELPER = "agent-a000000000000001";

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "marion-claude-list-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function write(name: string, text: string, time: number, entrypoint = "cli"): void {
  const path = join(home, "projects", "-work", name);
  mkdirSync(dirname(path), { recursive: true });
  const record = { type: "user", uuid: "row", entrypoint, cwd: "/work", isSidechain: name.includes(HELPER) };
  writeFileSync(path, `${JSON.stringify({ ...record, message: { content: text } })}\n`);
  utimesSync(path, new Date(time), new Date(time));
}

function reader(): ClaudeExternalSessions {
  return new ClaudeExternalSessions({
    configDirectory: home,
    desktopDirectory: join(home, "desktop"),
    liveSessions: async () => new Map(),
  });
}

async function titles(sessions: ClaudeExternalSessions): Promise<Record<string, string | null>> {
  return Object.fromEntries((await sessions.list()).map(({ nativeId, title }) => [nativeId, title]));
}

describe("the list of Claude sessions", () => {
  it("reads a file again only when its time or size changes", async () => {
    write(`${SESSION}.jsonl`, "First task", 1_000);
    const sessions = reader();
    expect(await titles(sessions)).toEqual({ [SESSION]: "First task" });
    write(`${SESSION}.jsonl`, "Other task", 1_000);
    expect(await titles(sessions)).toEqual({ [SESSION]: "First task" });
    write(`${SESSION}.jsonl`, "Task", 2_000);
    expect(await titles(sessions)).toEqual({ [SESSION]: "Task" });
  });

  it("puts a helper under its parent and leaves out a helper of a Marion Agent session", async () => {
    write(`${SESSION}.jsonl`, "First task", 1_000);
    write(join(SESSION, "subagents", `${HELPER}.jsonl`), "Look at the form", 1_000);
    write(`${OTHER}.jsonl`, "Marion task", 1_000, "marion");
    write(join(OTHER, "subagents", "agent-b000000000000001.jsonl"), "Marion helper", 1_000);
    const listed = await reader().list();
    expect(listed.map(({ id, parentId }) => [id, parentId])).toEqual([
      [`claude:${SESSION}`, null],
      [`claude:${HELPER}`, `claude:${SESSION}`],
    ]);
    expect(withListedParents(listed.slice(1))).toEqual([]);
  });
});
