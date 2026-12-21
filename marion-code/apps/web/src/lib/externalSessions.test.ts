import { describe, expect, it } from "vite-plus/test";

import {
  isExternalSessionList,
  isExternalSessionReplyResult,
  isExternalSessionTranscript,
} from "./externalSessions";

const session = {
  id: "claude:0f0e0d0c-0000-4000-8000-000000000001",
  app: "claude",
  origin: "desktop",
  title: null,
  folder: "/Users/me/project",
  model: null,
  status: "idle",
  open: false,
  reply: "send",
  replying: false,
  createdAt: 1,
  updatedAt: 2,
};
const list = { sessions: [session], apps: ["claude"], claudeReplies: false, truncated: false };
const transcript = {
  session,
  messages: [{ id: "1", role: "tool", text: "Read a file", at: null }],
  earlier: false,
  error: null,
};

describe("answers of the host", () => {
  it("accepts the shapes that Marion Agent sends", () => {
    expect(isExternalSessionList(list)).toBe(true);
    expect(isExternalSessionTranscript(transcript)).toBe(true);
    expect(isExternalSessionReplyResult({ state: "copied", id: session.id })).toBe(true);
  });

  it.each([
    ["no answer", undefined],
    ["an unknown app", { ...list, apps: ["cursor"] }],
    ["an unknown status", { ...list, sessions: [{ ...session, status: "paused" }] }],
    ["a time that is not a date", { ...list, sessions: [{ ...session, updatedAt: 1e20 }] }],
    ["too many sessions", { ...list, sessions: Array.from({ length: 601 }, () => session) }],
    ["sessions that are not a list", { ...list, sessions: { 0: session } }],
  ])("refuses a list with %s", (_name, value) => {
    expect(isExternalSessionList(value)).toBe(false);
  });

  it.each([
    ["no session", { ...transcript, session: null }],
    [
      "an unknown role",
      { ...transcript, messages: [{ id: "1", role: "system", text: "", at: 1 }] },
    ],
    ["an error that is not text", { ...transcript, error: { message: "x" } }],
  ])("refuses a transcript with %s", (_name, value) => {
    expect(isExternalSessionTranscript(value)).toBe(false);
  });

  it("refuses a reply result without an id", () => {
    expect(isExternalSessionReplyResult({ state: "sent", id: "" })).toBe(false);
  });
});
