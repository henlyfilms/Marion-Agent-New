import type { AgentMessage } from "@marion/ui/data";
import { describe, expect, it } from "vitest";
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

const shownIds = () => naturalThreadRows([question, steps, answer], "claude", () => false).map((row) => row.id);

describe("Reporter progress notes", () => {
  it("show each distinct progress note as chat text before the steps summary and the answer", () => {
    expect(shownIds()).toEqual(["question", "turn-1:narration:1", "steps", "answer"]);
  });
});
