import { describe, expect, it } from "vitest";
import { orderSimpleSidebarAgents, type SimpleSidebarAgentItem, stripMarkdownPreview } from "./simple-sidebar-order";

function agent(id: string, name: string, provider: string, executive = false): SimpleSidebarAgentItem {
  return { id, name, provider, executive };
}

describe("orderSimpleSidebarAgents", () => {
  const agents = [
    agent("a-zeta", "Zeta", "codex"),
    agent("a-chief", "Chief", "claude", true),
    agent("a-alpha", "Alpha", "antigravity"),
    agent("a-beta", "Beta", "claude"),
  ];

  const baseOptions = {
    pinnedIds: new Set<string>(),
    unreadIds: new Set<string>(["a-zeta"]),
    activityById: new Map<string, number>([
      ["a-alpha", 300],
      ["a-beta", 100],
      ["a-zeta", 200],
      ["a-chief", 50],
    ]),
  };

  it("keeps executive/pinned agents first across all sort orders", () => {
    expect(orderSimpleSidebarAgents(agents, "name", baseOptions).map((item) => item.id)).toEqual([
      "a-chief",
      "a-alpha",
      "a-beta",
      "a-zeta",
    ]);
    expect(orderSimpleSidebarAgents(agents, "recent", baseOptions).map((item) => item.id)).toEqual([
      "a-chief",
      "a-alpha",
      "a-zeta",
      "a-beta",
    ]);
  });

  it("sorts by provider then display name", () => {
    expect(orderSimpleSidebarAgents(agents, "provider", baseOptions).map((item) => item.id)).toEqual([
      "a-chief",
      "a-alpha",
      "a-beta",
      "a-zeta",
    ]);
  });

  it("puts unread agents first for unread-first and unread-group", () => {
    expect(orderSimpleSidebarAgents(agents, "unread-first", baseOptions).map((item) => item.id)).toEqual([
      "a-chief",
      "a-zeta",
      "a-alpha",
      "a-beta",
    ]);
    expect(orderSimpleSidebarAgents(agents, "unread-group", baseOptions).map((item) => item.id)).toEqual([
      "a-chief",
      "a-zeta",
      "a-alpha",
      "a-beta",
    ]);
  });

  it("strips markdown syntax from sidebar message previews", () => {
    expect(stripMarkdownPreview("Sent **GO** QA sign-off for `v0.81.11`")).toBe("Sent GO QA sign-off for v0.81.11");
    expect(stripMarkdownPreview("### Ready\n- See [PR #31](https://example.com) and _notes_")).toBe(
      "Ready See PR #31 and notes",
    );
  });
});
