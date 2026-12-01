import { type SortableSidebarChatItem, sortSidebarChatItems } from "@marion/ui/features/sidebar/sidebar-agent-order";
import { SIDEBAR_CHAT_ORDERS, sidebarChatOrderSortsSections } from "@marion/ui/features/sidebar/sidebar-types";
import { describe, expect, it } from "vitest";

function agentItem(id: string, name: string, provider: string): SortableSidebarChatItem {
  return {
    kind: "agent",
    id,
    agent: { name, provider },
  };
}

function channelItem(id: string, name: string): SortableSidebarChatItem {
  return {
    kind: "channel",
    id,
    channel: { name },
  };
}

describe("sidebar agent sorting", () => {
  const mixed: SortableSidebarChatItem[] = [
    agentItem("a-kanye", "Kanye", "antigravity"),
    channelItem("c-ops", "Ops Room"),
    agentItem("a-barry", "barry", "codex"),
    agentItem("a-jensen", "Jensen", "claude"),
    agentItem("a-olaf", "Olaf", "codex"),
    channelItem("c-alpha", "alpha"),
  ];

  it("exposes name and provider in SIDEBAR_CHAT_ORDERS and marks them as section-sorting", () => {
    expect(SIDEBAR_CHAT_ORDERS).toContain("name");
    expect(SIDEBAR_CHAT_ORDERS).toContain("provider");
    expect(sidebarChatOrderSortsSections("name")).toBe(true);
    expect(sidebarChatOrderSortsSections("provider")).toBe(true);
    expect(sidebarChatOrderSortsSections("manual")).toBe(false);
    expect(sidebarChatOrderSortsSections("unread-group")).toBe(false);
  });

  it("sorts agents and channels case-insensitively by name", () => {
    const sorted = sortSidebarChatItems(mixed, "name");
    expect(sorted.map((item) => item.id)).toEqual(["c-alpha", "a-barry", "a-jensen", "a-kanye", "a-olaf", "c-ops"]);
  });

  it("sorts agents by provider then name and places channels deterministically after agents", () => {
    const sorted = sortSidebarChatItems(mixed, "provider");
    expect(sorted.map((item) => item.id)).toEqual(["a-kanye", "a-jensen", "a-barry", "a-olaf", "c-alpha", "c-ops"]);
  });

  it("preserves layout order for manual and unread-group", () => {
    expect(sortSidebarChatItems(mixed, "manual").map((item) => item.id)).toEqual(mixed.map((item) => item.id));
    expect(sortSidebarChatItems(mixed, "unread-group").map((item) => item.id)).toEqual(mixed.map((item) => item.id));
  });

  it("sorts by recent and unread-first using activity and unread sets", () => {
    const activity = new Map<string, number>([
      ["a-olaf", 500],
      ["a-kanye", 300],
      ["a-jensen", 200],
      ["a-barry", 100],
      ["c-ops", 400],
      ["c-alpha", 50],
    ]);
    expect(sortSidebarChatItems(mixed, "recent", { activityById: activity }).map((item) => item.id)).toEqual([
      "a-olaf",
      "c-ops",
      "a-kanye",
      "a-jensen",
      "a-barry",
      "c-alpha",
    ]);
    expect(
      sortSidebarChatItems(mixed, "unread-first", {
        activityById: activity,
        unreadIds: new Set(["a-barry", "c-alpha"]),
      }).map((item) => item.id),
    ).toEqual(["a-barry", "c-alpha", "a-olaf", "c-ops", "a-kanye", "a-jensen"]);
  });
});
