import { type ConversationMessage, isConversationMessage } from "@marion/contracts/ipc";
import { ChatActionMarker } from "@marion/ui/features/conversation/ChatActionMarker";
import { render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { toAgentMessage } from "./app-message-projection";

const QUESTION = "The deploy must wait for the migration. Should I save it as the skill Worker deploys?";

const STORED: ConversationMessage = {
  id: "memory-review-1:skill-suggestion",
  turnId: "memory-review-1",
  author: "system",
  source: "system",
  status: "completed",
  createdAt: "2026-12-01T10:00:00.000Z",
  text: QUESTION,
  skillSuggestion: { name: "Worker deploys" },
};

describe("a skill question from an older version", () => {
  it.each(["skill-suggestion:create", "skill-suggestion:update:local-skill-00000000-0000-4000-8000-000000000001"])(
    "shows %s as plain history with no button",
    (itemType) => {
      const stored = JSON.parse(JSON.stringify({ ...STORED, itemType }));
      if (!isConversationMessage(stored)) throw new Error("The stored message does not load.");
      const marker = toAgentMessage(stored, "agent").actionMarker;
      if (marker?.kind !== "skill-suggestion") throw new Error("The message has no history line.");
      const view = render(() => <ChatActionMarker marker={marker} agents={[]} onSelectAgent={() => {}} />);
      expect(screen.getByText("Worker deploys")).toBeTruthy();
      expect(screen.getByText(QUESTION)).toBeTruthy();
      expect(screen.queryAllByRole("button")).toEqual([]);
      view.unmount();
    },
  );
});
