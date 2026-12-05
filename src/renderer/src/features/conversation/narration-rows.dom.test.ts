import type { AgentMessage } from "@marion/ui/data";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { naturalThreadRows } from "./narration-rows";

const question: AgentMessage = {
  id: "question",
  turnId: "turn-1",
  author: "you",
  body: "Who is on the release team?",
  time: "10:00",
  createdAt: "2026-12-01T10:00:00.000Z",
  kind: "text",
};

const steps: AgentMessage = {
  id: "steps",
  turnId: "turn-1",
  author: "agent",
  body: "",
  time: "10:00",
  kind: "thinking",
  items: ["Gathering the relevant information…", "Read the roster", "Gathering the relevant information…"],
  itemIds: ["turn-1:narration:1", "turn-1:tool:2", "turn-1:narration:3"],
  itemCreatedAt: ["2026-12-01T10:00:01.000Z", "2026-12-01T10:00:02.000Z", "2026-12-01T10:00:03.000Z"],
};

const answer: AgentMessage = {
  id: "answer",
  turnId: "turn-1",
  author: "agent",
  body: "Ada leads the release.",
  time: "10:01",
  createdAt: "2026-12-01T10:00:04.000Z",
  kind: "text",
};

const shownIds = (inlineNarration: boolean) =>
  naturalThreadRows([question, steps, answer], "claude", () => false, inlineNarration).map((row) => row.id);

describe("inline narration rows", () => {
  it("keep the question, the work card and the final answer, without progress notes, when narration is off", () => {
    expect(shownIds(false)).toEqual(["question", "steps", "answer"]);
  });

  it("add each distinct progress note before the work card when narration is on", () => {
    expect(shownIds(true)).toEqual(["question", "turn-1:narration:1", "steps", "answer"]);
  });
});

describe("inline narration preference", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  it("is off for a fresh profile", async () => {
    const { useInlineNarration } = await import("../../inline-narration-preference");
    expect(useInlineNarration()()).toBe(false);
  });

  it("keeps a saved choice and applies a change at once", async () => {
    window.localStorage.setItem("marion:inline-narration", "true");
    const { setInlineNarration, useInlineNarration } = await import("../../inline-narration-preference");
    const shown = useInlineNarration();
    expect(shown()).toBe(true);
    setInlineNarration(false);
    expect(window.localStorage.getItem("marion:inline-narration")).toBe("false");
    vi.resetModules();
    const reloaded = await import("../../inline-narration-preference");
    expect(reloaded.useInlineNarration()()).toBe(false);
  });
});
