import type { SidebarLayoutAction, SidebarLayoutSnapshot } from "@marion/contracts/ipc";
import { createMemo, createSignal } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { useServers } from "../servers/servers-context";
import {
  normalizeSidebarPeopleOrder,
  readSidebarPeopleOrder,
  type SidebarPeopleOrderByServer,
  writeSidebarPeopleOrder,
} from "./sidebar-people-order";
import { sidebarPort } from "./sidebar-port";
import { createSidebarPreferences } from "./sidebar-preferences";
import { defaultSidebarLayout } from "./sidebar-sections";

const Sidebar = createSimpleContext({
  name: "Sidebar",
  init: () => {
    const { activeServerId } = useServers();

    const [sidebarLayout, setSidebarLayout] = createSignal<SidebarLayoutSnapshot>(defaultSidebarLayout());
    const [sidebarPeopleOrderByServer, setSidebarPeopleOrderByServer] = createSignal<SidebarPeopleOrderByServer>(
      readSidebarPeopleOrder(),
    );
    const preferences = createSidebarPreferences({
      scope: activeServerId,
      sync: {
        supports: () => true,
        read: (serverId) => sidebarPort().agent.getSidebarPins(serverId),
        set: (serverId, items) => sidebarPort().agent.setSidebarPins({ items }, serverId),
        seed: (serverId, items) => sidebarPort().agent.seedSidebarPins({ items }, serverId),
      },
    });

    const sidebarPeopleOrder = createMemo(() => sidebarPeopleOrderByServer()[activeServerId()] ?? []);

    function loadLayout(): Promise<SidebarLayoutSnapshot | null> {
      return sidebarPort().agent.getSidebarLayout();
    }

    async function applySidebarLayoutAction(action: SidebarLayoutAction): Promise<SidebarLayoutSnapshot> {
      const layout = await sidebarPort().agent.mutateSidebarLayout(action);
      setSidebarLayout((current) => (layout.revision >= current.revision ? layout : current));
      return layout;
    }

    async function mutateSidebarLayout(action: SidebarLayoutAction): Promise<void> {
      await applySidebarLayoutAction(action);
    }

    function reorderSidebarPeople(memberIds: string[]): void {
      const serverId = activeServerId();
      setSidebarPeopleOrderByServer((current) => {
        const order = normalizeSidebarPeopleOrder(memberIds);
        const next = { ...current };
        if (order.length > 0) next[serverId] = order;
        else delete next[serverId];
        writeSidebarPeopleOrder(next);
        return next;
      });
    }

    return {
      sidebarLayout,
      setSidebarLayout,
      loadLayout,
      mutateSidebarLayout,
      applySidebarLayoutAction,
      ...preferences,
      sidebarPeopleOrder,
      reorderSidebarPeople,
    };
  },
});

export const SidebarProvider = Sidebar.provider;
export const useSidebar = Sidebar.use;
