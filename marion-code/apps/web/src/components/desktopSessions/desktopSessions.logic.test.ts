import { describe, expect, it } from "vite-plus/test";

import type {
  ExternalSession,
  ExternalSessionMessage,
  ExternalSessionTranscript,
} from "~/lib/externalSessions";

import {
  desktopReplyHint,
  desktopReplyMode,
  desktopTranscriptRows,
  folderName,
  groupDesktopSessions,
  settlePendingReplies,
  type DesktopSessionFilter,
  type PendingReply,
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
    reply: "send",
    replying: false,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function message(
  id: string,
  role: ExternalSessionMessage["role"],
  text = id,
  at: number | null = null,
): ExternalSessionMessage {
  return { id, role, text, at };
}

const ids = (sessions: readonly ExternalSession[]) => sessions.map(({ id }) => id);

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

describe("reply mode", () => {
  it.each([
    [{ reply: "send" }, "reply", "Claude answers in this session. The app can stay closed."],
    [{ reply: "send", replying: true }, "reply", "Claude gets your message after this reply."],
    [{ reply: "queue", app: "codex" }, "reply", "ChatGPT takes your message when it is ready."],
    [{ reply: "connect" }, "copy", "Claude answers in a copy of this session."],
    [{ reply: "restart" }, "copy", "Claude answers in a copy of this session."],
    [
      { reply: "app", app: "antigravity" },
      "app",
      "This session is open in Antigravity. Reply to it there.",
    ],
  ] as const)("describes %j", (patch, mode, hint) => {
    const target = session("one", patch);
    expect(desktopReplyMode(target)).toBe(mode);
    expect(desktopReplyHint(target)).toBe(hint);
  });
});

describe("desktopTranscriptRows", () => {
  it("joins the tool steps between two messages", () => {
    const rows = desktopTranscriptRows([
      message("t0", "tool", "first"),
      message("u1", "user"),
      message("t1", "tool", "read\nedit"),
      message("t2", "tool", "test"),
      message("a1", "assistant"),
    ]);
    expect(rows.map((row) => (row.kind === "steps" ? row.steps : row.message.id))).toEqual([
      ["first"],
      "u1",
      ["read", "edit", "test"],
      "a1",
    ]);
  });
});

describe("settlePendingReplies", () => {
  const reply = (patch: Partial<PendingReply> = {}): PendingReply => ({
    key: "one",
    text: "go on",
    state: "sent",
    sentAt: 100_000,
    acceptedAt: 100_500,
    knownIds: new Set(["before"]),
    ...patch,
  });
  const transcript = (
    patch: Partial<ExternalSession>,
    messages: readonly ExternalSessionMessage[] = [],
    error: string | null = null,
  ): ExternalSessionTranscript => ({
    session: session("one", patch),
    messages,
    earlier: false,
    error,
  });

  it("keeps a reply until its own message is in the conversation", () => {
    const before = message("before", "user", "go on", 100_000);
    const running = transcript({ replying: true }, [before]);
    expect(settlePendingReplies([reply()], running, 101_000).pending).toHaveLength(1);
    const taken = transcript({ replying: true }, [before, message("new", "user", "go  on\n")]);
    expect(settlePendingReplies([reply()], taken, 101_000)).toEqual({
      pending: [],
      failedText: null,
    });
  });

  it("uses one message for one reply", () => {
    const pending = [reply(), reply({ key: "two" })];
    const taken = transcript({ replying: true }, [message("new", "user", "go on", 100_100)]);
    expect(settlePendingReplies(pending, taken, 101_000).pending).toEqual([pending[1]]);
  });

  it("gives the text back when the reply fails", () => {
    const failed = transcript({}, [], "No network");
    expect(settlePendingReplies([reply()], failed, 101_000)).toEqual({
      pending: [],
      failedText: "go on",
    });
  });

  it("ignores a read that started before the reply was accepted", () => {
    const stale = transcript({}, [], "An older error");
    expect(settlePendingReplies([reply()], stale, 100_200).pending).toHaveLength(1);
  });

  it("keeps a message that waits for an open app", () => {
    const waiting = transcript({ open: true, reply: "queue" });
    expect(
      settlePendingReplies([reply({ state: "queued" })], waiting, 200_000).pending,
    ).toHaveLength(1);
  });
});
