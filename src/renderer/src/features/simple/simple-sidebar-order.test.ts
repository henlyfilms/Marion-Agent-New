import type { SidebarLayoutSnapshot } from "@marion/contracts/ipc";
import type { SidebarPinnedItem } from "@marion/ui/features/sidebar/sidebar-pins";
import { describe, expect, it } from "vitest";
import {
  applySimpleSidebarMove,
  buildSimpleSidebarFolders,
  groupSimpleSidebarAgents,
  planSimpleFolderMove,
  planSimpleFolderNest,
  planSimpleSidebarReorder,
  reorderSimplePinnedItems,
  type SimpleSidebarAgentItem,
  simpleFolderAgents,
  simpleFolderAgentsDeep,
  simpleFolderCanNest,
  simpleFolderChatCount,
  simpleFolderDestinations,
  simpleFolderLabel,
  stripMarkdownPreview,
} from "./simple-sidebar-order";

function agent(id: string, name: string, provider: string, executive = false): SimpleSidebarAgentItem {
  return { id, name, provider, executive };
}

function layout(overrides: Partial<SidebarLayoutSnapshot> = {}): SidebarLayoutSnapshot {
  return {
    revision: 1,
    sections: [],
    order: ["people", "unassigned"],
    agentAssignments: {},
    agentOrder: [],
    ...overrides,
  };
}

const pin = (id: string): SidebarPinnedItem => ({ kind: "agent", id });
const ids = (items: readonly SimpleSidebarAgentItem[]) => items.map((item) => item.id);

describe("groupSimpleSidebarAgents", () => {
  const agents = [
    agent("a-zeta", "Zeta", "codex"),
    agent("a-chief", "Chief", "claude", true),
    agent("a-alpha", "Alpha", "antigravity"),
    agent("a-beta", "Beta", "claude"),
    agent("a-gamma", "Gamma", "gemini"),
  ];
  const base = {
    pinnedItems: [pin("a-gamma")],
    layout: layout({ agentOrder: ["a-beta", "a-zeta", "a-alpha"] }),
    unreadIds: new Set<string>(["a-zeta"]),
    activityById: new Map<string, number>([
      ["a-alpha", 300],
      ["a-beta", 100],
      ["a-zeta", 200],
    ]),
  };

  it("puts the executive and starred agents in the top grid and keeps them out of the list", () => {
    const groups = groupSimpleSidebarAgents(agents, "name", base);
    expect(ids(groups.pinned)).toEqual(["a-chief", "a-gamma"]);
    expect(ids(groups.listed)).toEqual(["a-alpha", "a-beta", "a-zeta"]);
  });

  it("uses the saved Advanced layout order for the manual sort", () => {
    expect(ids(groupSimpleSidebarAgents(agents, "manual", base).listed)).toEqual(["a-beta", "a-zeta", "a-alpha"]);
  });

  it("keeps the starred grid in pin order for every sort", () => {
    const pinnedItems = [pin("a-gamma"), pin("a-alpha")];
    for (const order of ["manual", "recent", "name", "provider"] as const) {
      expect(ids(groupSimpleSidebarAgents(agents, order, { ...base, pinnedItems }).pinned)).toEqual([
        "a-chief",
        "a-gamma",
        "a-alpha",
      ]);
    }
  });

  it("sorts the list by recent activity, provider and unread state", () => {
    expect(ids(groupSimpleSidebarAgents(agents, "recent", base).listed)).toEqual(["a-alpha", "a-zeta", "a-beta"]);
    expect(ids(groupSimpleSidebarAgents(agents, "provider", base).listed)).toEqual(["a-alpha", "a-beta", "a-zeta"]);
    expect(ids(groupSimpleSidebarAgents(agents, "unread-first", base).listed)[0]).toBe("a-zeta");
    expect(ids(groupSimpleSidebarAgents(agents, "unread-group", base).listed)[0]).toBe("a-zeta");
  });
});

describe("Simple sidebar drag reorder", () => {
  it("moves an agent before or after its drop target", () => {
    expect(applySimpleSidebarMove(["a", "b", "c", "d"], { id: "d", targetId: "b", after: false })).toEqual([
      "a",
      "d",
      "b",
      "c",
    ]);
    expect(applySimpleSidebarMove(["a", "b", "c", "d"], { id: "a", targetId: "c", after: true })).toEqual([
      "b",
      "c",
      "a",
      "d",
    ]);
    expect(applySimpleSidebarMove(["a", "b"], { id: "a", targetId: "a", after: true })).toEqual(["a", "b"]);
  });

  it("persists one move-agent action when the list already uses the manual order", () => {
    const actions = planSimpleSidebarReorder(
      ["a", "b", "c"],
      { id: "c", targetId: "a", after: false },
      layout(),
      false,
    );
    expect(actions).toEqual([{ type: "move-agent", agentId: "c", sectionId: null, beforeAgentId: "a" }]);
  });

  it("moves the agent into the drop target's folder so the saved layout stays valid", () => {
    const foldered = layout({
      sections: [{ id: "team", name: "Team" }],
      order: ["people", "team", "unassigned"],
      agentAssignments: { b: "team", c: "team" },
    });
    const actions = planSimpleSidebarReorder(["a", "b", "c"], { id: "a", targetId: "b", after: true }, foldered, false);
    expect(actions).toEqual([{ type: "move-agent", agentId: "a", sectionId: "team", beforeAgentId: "c" }]);
  });

  it("saves the whole shown order when the drop switches a sorted list to manual", () => {
    const actions = planSimpleSidebarReorder(["a", "b", "c"], { id: "c", targetId: "b", after: false }, layout(), true);
    expect(actions).toEqual([
      { type: "move-agent", agentId: "b", sectionId: null, beforeAgentId: null },
      { type: "move-agent", agentId: "c", sectionId: null, beforeAgentId: "b" },
      { type: "move-agent", agentId: "a", sectionId: null, beforeAgentId: "c" },
    ]);
  });

  it("does nothing when the drop does not change the order", () => {
    expect(planSimpleSidebarReorder(["a", "b"], { id: "a", targetId: "b", after: false }, layout(), true)).toEqual([]);
  });

  it("reorders starred agents without moving pinned channels or hidden agents", () => {
    const saved: SidebarPinnedItem[] = [pin("x"), { kind: "channel", id: "news" }, pin("hidden"), pin("y"), pin("z")];
    expect(reorderSimplePinnedItems(saved, null, ["x", "y", "z"], { id: "z", targetId: "x", after: false })).toEqual([
      pin("z"),
      { kind: "channel", id: "news" },
      pin("hidden"),
      pin("x"),
      pin("y"),
    ]);
  });

  it("keeps the executive first in the starred grid order", () => {
    expect(
      reorderSimplePinnedItems([pin("x"), pin("y")], "boss", ["boss", "x", "y"], {
        id: "y",
        targetId: "x",
        after: false,
      }),
    ).toEqual([pin("boss"), pin("y"), pin("x")]);
  });
});

describe("stripMarkdownPreview", () => {
  it("strips markdown syntax from sidebar message previews", () => {
    expect(stripMarkdownPreview("Sent **GO** QA sign-off for `v0.81.11`")).toBe("Sent GO QA sign-off for v0.81.11");
    expect(stripMarkdownPreview("### Ready\n- See [PR #31](https://example.com) and _notes_")).toBe(
      "Ready See PR #31 and notes",
    );
  });
});

describe("Simple sidebar folders", () => {
  const agents = [
    agent("a-one", "One", "claude"),
    agent("a-two", "Two", "codex"),
    agent("a-three", "Three", "gemini"),
    agent("a-four", "Four", "claude"),
  ];
  const foldered = layout({
    sections: [
      { id: "work", name: "Work" },
      { id: "deep", name: "Deep", parentId: "work" },
      { id: "home", name: "Home" },
    ],
    order: ["people", "home", "work", "unassigned", "deep"],
    agentAssignments: { "a-one": "work", "a-two": "deep", "a-three": "home" },
  });

  it("keeps a flat list without headers when there are no folders", () => {
    const tree = buildSimpleSidebarFolders(agents, layout());
    expect(tree.headed).toBe(false);
    expect(tree.rootIds).toEqual(["unassigned"]);
    expect(ids(simpleFolderAgents(tree))).toEqual(ids(agents));
  });

  it("nests folders in the saved Advanced order and lists agents depth first", () => {
    const tree = buildSimpleSidebarFolders(agents, foldered);
    expect(tree.headed).toBe(true);
    expect(tree.rootIds).toEqual(["home", "work", "unassigned"]);
    expect(tree.nodes.get("work")?.childIds).toEqual(["deep"]);
    expect(tree.nodes.get("deep")?.depth).toBe(1);
    expect(ids(simpleFolderAgents(tree))).toEqual(["a-three", "a-one", "a-two", "a-four"]);
    expect(ids(simpleFolderAgentsDeep(tree, "work"))).toEqual(["a-one", "a-two"]);
    expect(simpleFolderLabel(tree, "deep")).toBe("Work / Deep");
  });

  it("skips the agents of collapsed folders for keyboard order", () => {
    const tree = buildSimpleSidebarFolders(agents, foldered);
    expect(ids(simpleFolderAgents(tree, (sectionId) => sectionId !== "work"))).toEqual(["a-three", "a-four"]);
  });

  it("keeps empty folders and hides an empty Unassigned group", () => {
    const tree = buildSimpleSidebarFolders(agents.slice(0, 3), foldered);
    expect(tree.rootIds).toEqual(["home", "work"]);
    expect(buildSimpleSidebarFolders([], foldered).rootIds).toEqual(["home", "work"]);
  });

  it("puts channels in their folder and counts them with the agents", () => {
    const channelLayout = { ...foldered, agentAssignments: { ...foldered.agentAssignments, "c-room": "deep" } };
    const tree = buildSimpleSidebarFolders(agents, channelLayout, undefined, [{ id: "c-room" }, { id: "c-hall" }]);
    expect(tree.nodes.get("deep")?.channels.map((channel) => channel.id)).toEqual(["c-room"]);
    expect(tree.nodes.get("unassigned")?.channels.map((channel) => channel.id)).toEqual(["c-hall"]);
    expect(simpleFolderChatCount(tree, "work")).toBe(3);
    expect(buildSimpleSidebarFolders([], layout(), undefined, [{ id: "c-hall" }]).rootIds).toEqual(["unassigned"]);
  });

  it("uses an optimistic section while a move is saved", () => {
    const tree = buildSimpleSidebarFolders(agents, foldered, (agentId) => (agentId === "a-four" ? "home" : "work"));
    expect(ids(tree.nodes.get("home")?.agents ?? [])).toEqual(["a-four"]);
  });

  it("moves folders among their siblings like the Advanced sidebar", () => {
    const tree = buildSimpleSidebarFolders(agents, foldered);
    expect(planSimpleFolderMove(tree, "work", "up")).toEqual({
      type: "nest",
      sectionId: "work",
      parentId: null,
      beforeSectionId: "home",
    });
    expect(planSimpleFolderMove(tree, "home", "down")).toEqual({
      type: "nest",
      sectionId: "home",
      parentId: null,
      beforeSectionId: "unassigned",
    });
    expect(planSimpleFolderMove(tree, "home", "up")).toBeNull();
    expect(planSimpleFolderMove(tree, "unassigned", "down")).toBeNull();
    expect(planSimpleFolderMove(tree, "deep", "up")).toBeNull();
  });

  it("nests folders only where the folder depth allows it", () => {
    const tree = buildSimpleSidebarFolders(agents, foldered);
    expect(simpleFolderCanNest(tree, "work", "deep")).toBe(false);
    expect(simpleFolderCanNest(tree, "home", "deep")).toBe(true);
    expect(simpleFolderCanNest(tree, "work", "home")).toBe(true);
    expect(simpleFolderCanNest(tree, "unassigned", "home")).toBe(false);
    expect(simpleFolderDestinations(tree, "deep")).toEqual(["home"]);
    expect(planSimpleFolderNest(tree, "deep", null)).toEqual({
      type: "nest",
      sectionId: "deep",
      parentId: null,
      beforeSectionId: null,
    });
    expect(planSimpleFolderNest(tree, "deep", "work")).toBeNull();
  });
});
