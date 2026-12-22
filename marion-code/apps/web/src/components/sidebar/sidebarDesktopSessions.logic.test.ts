import { describe, expect, it } from "vite-plus/test";

import type { ExternalSession } from "~/lib/externalSessions";

import { desktopSessionRows } from "../desktopSessions/desktopSessions.logic";
import {
  desktopRowOrderKeys,
  mergeDesktopRows,
  projectOfFolder,
  searchDesktopSessions,
  sidebarDesktopSessions,
  visibleDesktopRows,
  type SidebarDesktopSessionsInput,
} from "./sidebarDesktopSessions.logic";

const HOUR = 3_600_000;
const LOCAL = "local" as never;

function session(id: string, patch: Partial<ExternalSession> = {}): ExternalSession {
  return {
    id: `claude:${id}`,
    app: "claude",
    origin: "desktop",
    title: id,
    folder: "/work/app",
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

const thread = (id: string, environmentId = LOCAL) => ({ id, environmentId }) as never;
const threadOf = (id: string) => `desktop-session:claudeAgent:${id}`;

function show(patch: Partial<SidebarDesktopSessionsInput<{ id: never; environmentId: never }>>) {
  const shown = sidebarDesktopSessions({
    sessions: [],
    threads: [],
    archivedThreadIds: new Set(),
    localEnvironmentId: LOCAL,
    routeThreadId: null,
    choices: { desktop: true, terminal: false },
    inScope: () => true,
    ...patch,
  });
  return {
    threads: shown.threads.map(({ id }) => id),
    rows: shown.rows.map((row) => row.session.title),
    archived: shown.archived.map((row) => row.session.title),
  };
}

describe("the desktop app threads of the sidebar", () => {
  it("lists the newest first, archived ones apart, and hides terminal sessions at first", () => {
    const sessions = [
      session("old", { updatedAt: HOUR }),
      session("new", { updatedAt: 3 * HOUR }),
      session("done", { archived: true }),
      session("shell", { origin: "terminal", updatedAt: 2 * HOUR }),
      session("helper", { parentId: "claude:new" }),
    ];
    expect(show({ sessions })).toEqual({ threads: [], rows: ["new", "old"], archived: ["done"] });
    expect(show({ sessions, choices: { desktop: false, terminal: true } }).rows).toEqual(["shell"]);
    expect(show({ sessions, choices: { desktop: true, terminal: true } }).rows).toEqual([
      "new",
      "shell",
      "old",
    ]);
    expect(show({ sessions, inScope: () => false }).rows).toEqual([]);
  });

  it("shows a session that is a Marion Code thread one time", () => {
    const sessions = [session("a"), session("b"), session("c")];
    const threads = [
      thread("normal"),
      thread(threadOf("a")),
      thread(`${threadOf("b")}:2`),
      thread(threadOf("c"), "other-mac" as never),
    ];
    expect(show({ sessions, threads })).toEqual({
      threads: ["normal", threadOf("a"), `${threadOf("b")}:2`, threadOf("c")],
      rows: ["c"],
      archived: [],
    });
  });

  it("keeps a session archived after it became a thread, from either side", () => {
    const sessions = [session("a", { archived: true }), session("b")];
    expect(
      show({
        sessions,
        threads: [thread(threadOf("a"))],
        archivedThreadIds: new Set([threadOf("b")]),
      }),
    ).toEqual({ threads: [], rows: [], archived: ["a", "b"] });
  });

  it("uses the two switches for threads too, but keeps the open one", () => {
    const sessions = [session("a"), session("b", { origin: "terminal" })];
    const threads = [thread(threadOf("a")), thread(threadOf("b")), thread("import:codex:x")];
    expect(show({ sessions, threads }).threads).toEqual([threadOf("a"), "import:codex:x"]);
    expect(
      show({
        sessions,
        threads,
        routeThreadId: threadOf("a"),
        choices: { desktop: false, terminal: true },
      }).threads,
    ).toEqual([threadOf("a"), threadOf("b"), "import:codex:x"]);
  });
});

describe("the place of a row", () => {
  it("goes between threads by time and never into a group", () => {
    const rows = desktopSessionRows([
      session("a", { updatedAt: 5 * HOUR }),
      session("b", { updatedAt: 5 * HOUR }),
      session("c", { updatedAt: HOUR }),
    ]);
    const keys = [...desktopRowOrderKeys(rows).values()];
    expect(keys).toEqual(keys.toSorted());
    expect(new Set(keys).size).toBe(3);
    const merged = mergeDesktopRows({
      items: [9, 3, 2],
      rows: [5, 2.5, 1],
      goesBefore: (row, item) => row > item && item !== 2,
    });
    expect(merged).toEqual([9, 5, 3, 2, 2.5, 1]);
  });

  it("shows a page and always the open session", () => {
    const rows = desktopSessionRows([
      session("a"),
      session("b"),
      session("c"),
      session("d", { parentId: "claude:c" }),
    ]);
    const shown = (open: string | null) =>
      visibleDesktopRows(rows, 1, open).map((row) => row.session.title);
    expect(shown(null)).toEqual(["a"]);
    expect(shown("claude:a")).toEqual(["a"]);
    expect(shown("claude:d")).toEqual(["a", "c"]);
  });

  it("belongs to the closest project folder", () => {
    const projects = [
      { key: "app", root: "/work/app" },
      { key: "web", root: "/work/app/web/" },
    ];
    expect(projectOfFolder("/work/app/web/src", projects)).toBe("web");
    expect(projectOfFolder("/work/app", projects)).toBe("app");
    expect(projectOfFolder("/work/app-2", projects)).toBeNull();
    expect(projectOfFolder(null, projects)).toBeNull();
  });

  it("is found by its title and its folder, helpers too", () => {
    const rows = desktopSessionRows([
      session("Fix login"),
      session("Other", { folder: "/work/login" }),
      session("login tests", { parentId: "claude:Other" }),
    ]);
    expect(searchDesktopSessions(rows, " LOGIN ").map(({ title }) => title)).toEqual([
      "Fix login",
      "Other",
      "login tests",
    ]);
    expect(searchDesktopSessions(rows, " ")).toEqual([]);
  });
});
