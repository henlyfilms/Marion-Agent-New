import { describe, expect, it } from "vite-plus/test";

import type {
  ExternalSession,
  ExternalSessionMessage,
  ExternalSessionStep,
} from "~/lib/externalSessions";

import {
  changedLines,
  firstNewMessageId,
  folderName,
  groupDesktopSessions,
  latestMessageAt,
  runningStep,
  stepCounts,
  stepSubject,
  type DesktopSessionFilter,
  type DesktopSessionRow,
} from "./desktopSessions.logic";

const EVERYTHING: DesktopSessionFilter = { app: "all", terminal: true, text: "" };

function session(id: string, patch: Partial<ExternalSession> = {}): ExternalSession {
  return {
    id,
    app: "claude",
    origin: "desktop",
    title: id,
    folder: "/Users/me/project",
    model: null,
    status: "idle",
    open: false,
    archived: false,
    parentId: null,
    continued: null,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function step(patch: Partial<ExternalSessionStep> = {}): ExternalSessionStep {
  return {
    id: "step",
    kind: "command",
    title: "Run the tests",
    detail: null,
    output: null,
    state: "done",
    added: null,
    removed: null,
    ...patch,
  };
}

const said = (id: string, at: number | null): ExternalSessionMessage => ({
  id,
  at,
  type: "assistant",
  text: id,
});

const ids = (rows: readonly DesktopSessionRow[]) => rows.map(({ session }) => session.id);

describe("groupDesktopSessions", () => {
  it("puts sessions that work, wait or are open first, and the rest by time", () => {
    const groups = groupDesktopSessions(
      [
        session("old", { updatedAt: 5 }),
        session("open", { open: true, updatedAt: 90 }),
        session("new", { updatedAt: 80 }),
        session("working", { status: "working" }),
        session("waiting", { status: "waiting" }),
      ],
      EVERYTHING,
    );
    expect(ids(groups.active)).toEqual(["waiting", "working", "open"]);
    expect(ids(groups.recent)).toEqual(["new", "old"]);
  });

  it("keeps the order of active sessions while their times change", () => {
    const order = (first: number, second: number) =>
      ids(
        groupDesktopSessions(
          [
            session("a", { status: "working", createdAt: 1, updatedAt: first }),
            session("b", { status: "working", createdAt: 2, updatedAt: second }),
          ],
          EVERYTHING,
        ).active,
      );
    expect(order(10, 20)).toEqual(order(20, 10));
  });

  it("filters by app and text, and counts the terminal sessions it hides", () => {
    const sessions = [
      session("fix login", { app: "codex" }),
      session("fix logout", { app: "codex", origin: "terminal" }),
      session("fix login page", { app: "claude" }),
      session("other", { app: "codex", folder: "/Users/me/login" }),
    ];
    const groups = groupDesktopSessions(sessions, { app: "codex", terminal: false, text: " LOG " });
    expect(ids(groups.recent)).toEqual(["fix login", "other"]);
    expect(groups.hiddenTerminal).toBe(1);
  });

  it("keeps archived sessions apart and puts helpers in the session that started them", () => {
    const sessions = [
      session("main"),
      session("helper", { parentId: "main" }),
      session("deep", { parentId: "helper", title: "find the leak" }),
      session("old", { archived: true, open: true }),
    ];
    const groups = groupDesktopSessions(sessions, EVERYTHING);
    expect(ids(groups.recent)).toEqual(["main"]);
    expect(groups.recent[0]?.helpers.map(({ id }) => id)).toEqual(["helper", "deep"]);
    expect(ids(groups.active)).toEqual([]);
    expect(ids(groups.archived)).toEqual(["old"]);
    const found = groupDesktopSessions(sessions, { ...EVERYTHING, text: "leak" });
    expect(ids(found.recent)).toEqual(["main"]);
    expect(found.recent[0]?.helpers.map(({ id }) => id)).toEqual(["deep"]);
  });
});

describe("folderName", () => {
  it.each([
    [null, null],
    ["/Users/me/project", "project"],
    ["/Users/me/project/", "project"],
    ["/", "/"],
  ])("names %j as %j", (folder, name) => {
    expect(folderName(folder)).toBe(name);
  });
});

describe("steps", () => {
  it("counts the work by kind and leaves out thoughts", () => {
    const steps = [step({ kind: "thought" }), step(), step({ kind: "read" }), step()];
    expect(stepCounts(steps)).toEqual([
      { kind: "command", count: 2 },
      { kind: "read", count: 1 },
    ]);
    expect(stepCounts([step({ kind: "thought" })])).toEqual([{ kind: "thought", count: 1 }]);
  });

  it("adds the changed lines", () => {
    expect(changedLines([step({ added: 2, removed: 0 }), step({ added: 1, removed: 4 })])).toEqual({
      added: 3,
      removed: 4,
    });
    expect(changedLines([step(), step({ added: 0, removed: 0 })])).toBeNull();
  });

  it("names a file without its folder and keeps other titles", () => {
    expect(stepSubject({ kind: "read", title: "/work/site/form.ts" })).toBe("form.ts");
    expect(stepSubject({ kind: "command", title: "ls /work/site" })).toBe("ls /work/site");
  });

  it("finds the step that runs now, also above the task list", () => {
    const running = step({ state: "running" });
    const messages: ExternalSessionMessage[] = [
      { id: "steps", at: 1, type: "steps", steps: [step(), running] },
      { id: "plan", at: 1, type: "plan", intro: null, items: [] },
    ];
    expect(runningStep(messages)).toBe(running);
    expect(runningStep([...messages, said("after", 2)])).toBeNull();
  });
});

describe("new messages", () => {
  const messages = [said("a", 10), said("b", null), said("c", 30)];

  it("starts at the first message after the last visit", () => {
    expect(firstNewMessageId(messages, 20)).toBe("c");
    expect(firstNewMessageId(messages, 30)).toBeNull();
  });

  it("marks nothing on a first visit or when everything is new", () => {
    expect(firstNewMessageId(messages, null)).toBeNull();
    expect(firstNewMessageId(messages, 5)).toBeNull();
  });

  it("reads the latest time", () => {
    expect(latestMessageAt(messages)).toBe(30);
    expect(latestMessageAt([said("b", null)])).toBeNull();
  });
});
