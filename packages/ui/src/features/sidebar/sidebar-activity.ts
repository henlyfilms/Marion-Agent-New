import { createMemo } from "solid-js";

export interface SidebarActivitySource {
  id: string;
  at: string | null | undefined;
}

export function sidebarChatActivity(at: string | null | undefined): number {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
}

export function sidebarAgentActivitySource(agent: { id: string; updatedAt?: string | null | undefined }) {
  return { id: agent.id, at: agent.updatedAt };
}

export function sidebarChannelActivitySource(channel: {
  id: string;
  createdAt: string;
  lastMessage: { at: string } | null;
}): SidebarActivitySource {
  return { id: channel.id, at: channel.lastMessage?.at ?? channel.createdAt };
}

export function createSidebarActivity(options: {
  enabled: () => boolean;
  sources: () => readonly SidebarActivitySource[];
  dragActive: () => boolean;
}) {
  let held = "";
  const key = createMemo(() => {
    if (!options.enabled()) {
      held = "";
      return "";
    }
    const next = options
      .sources()
      .map((source) => `${source.id}\t${sidebarChatActivity(source.at)}`)
      .join("\n");
    if (!options.dragActive()) held = next;
    return held;
  });
  return createMemo(
    () =>
      new Map(
        (key() ? key().split("\n") : []).map((entry) => {
          const [chatId = "", time = "0"] = entry.split("\t");
          return [chatId, Number(time)] as const;
        }),
      ),
  );
}
