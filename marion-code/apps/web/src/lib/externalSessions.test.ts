import { describe, expect, it } from "vite-plus/test";

import {
  isContinuedThread,
  isExternalSessionList,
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
  archived: false,
  parentId: null,
  continued: null,
  createdAt: 1,
  updatedAt: 2,
};
const content = { sessions: [session], apps: ["claude"] };
const list = { version: "v1", content };
const withSession = (patch: object) => ({
  ...list,
  content: { ...content, sessions: [{ ...session, ...patch }] },
});
const step = {
  id: "s",
  kind: "read",
  title: "form.ts",
  detail: null,
  output: null,
  state: "done",
  added: null,
  removed: null,
};
const messages = [
  { id: "1", at: 1, type: "user", text: "Go", images: 0 },
  { id: "2", at: null, type: "assistant", text: "Done" },
  { id: "3", at: 1, type: "steps", steps: [step] },
  { id: "4", at: 1, type: "plan", intro: null, items: [{ text: "Test", state: "active" }] },
  { id: "5", at: 1, type: "report", title: null, text: "Ready" },
  {
    id: "6",
    at: 1,
    type: "question",
    questions: [{ question: "Which?", options: ["A", "B"], answer: "A" }],
  },
  { id: "7", at: 1, type: "recap", text: "Ready", ask: null },
  { id: "8", at: 1, type: "notice", notice: "compacted", text: null },
];
const transcript = {
  session,
  version: "v1",
  workingSince: null,
  content: { messages, earlier: false },
};
const withMessage = (message: unknown) => ({
  ...transcript,
  content: { messages: [message], earlier: false },
});

describe("answers of the host", () => {
  it("accepts the shapes that Marion Agent sends", () => {
    expect(isExternalSessionList(list)).toBe(true);
    expect(isExternalSessionTranscript(transcript)).toBe(true);
    expect(isExternalSessionTranscript({ ...transcript, content: null })).toBe(true);
    const thread = { workspaceRoot: "/Users/me/project", threadId: "desktop-app:one" };
    expect(isContinuedThread(thread)).toBe(true);
    const continued = { ...session, continued: thread };
    expect(isExternalSessionList(withSession(continued))).toBe(true);
    expect(isExternalSessionList({ ...list, content: null })).toBe(true);
    const many = Array.from({ length: 2_000 }, () => session);
    expect(isExternalSessionList({ ...list, content: { ...content, sessions: many } })).toBe(true);
  });

  it.each([
    ["no answer", undefined],
    ["an unknown app", { ...list, content: { ...content, apps: ["cursor"] } }],
    ["an unknown status", withSession({ status: "paused" })],
    ["a time that is not a date", withSession({ updatedAt: 1e20 })],
    ["no archived state", withSession({ archived: undefined })],
    ["no parent state", withSession({ parentId: undefined })],
    ["no version", { content }],
    ["sessions that are not a list", { ...list, content: { ...content, sessions: { 0: session } } }],
  ])("refuses a list with %s", (_name, value) => {
    expect(isExternalSessionList(value)).toBe(false);
  });

  it.each([
    ["no session", { ...transcript, session: null }],
    ["an unknown message", withMessage({ id: "1", at: 1, type: "system", text: "" })],
    ["an unknown step", withMessage({ ...messages[2], steps: [{ ...step, kind: "dance" }] })],
    ["no version", { ...transcript, version: undefined }],
  ])("refuses a transcript with %s", (_name, value) => {
    expect(isExternalSessionTranscript(value)).toBe(false);
  });

  it("refuses a chat without a thread", () => {
    expect(isContinuedThread({ workspaceRoot: "/Users/me/project", threadId: "" })).toBe(false);
  });
});
