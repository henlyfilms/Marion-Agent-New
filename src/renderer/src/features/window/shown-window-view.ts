import { onSettled } from "solid-js";
import {
  AgentUsagePanel,
  CrmPage,
  LibraryPanel,
  ServerSettingsModal,
  SettingsModal,
  StatsPage,
  WorkflowsPage,
} from "../../lazy-views";
import { createShownView } from "../../view-swap";
import { type WindowPage, windowPageKind } from "./window-page-context";

export interface ShownWindowView {
  page: WindowPage;
  serverId: string | null;
  agentId: string | undefined;
}

type LazyView = { preload: () => Promise<unknown> };

const LAZY_PAGES: Partial<Record<WindowPage, LazyView>> = {
  usage: AgentUsagePanel,
  stats: StatsPage,
  library: LibraryPanel,
  crm: CrmPage,
  workflows: WorkflowsPage,
  settings: SettingsModal,
  "server-settings": ServerSettingsModal,
};
const IDLE_PAGES = ["settings", "usage", "stats"] as const satisfies readonly WindowPage[];
const IDLE_DELAY_MS = 1_500;

const loadedPages = new Set<WindowPage>();

function loadPage(page: WindowPage): Promise<unknown> | undefined {
  const view = LAZY_PAGES[page];
  if (!view || loadedPages.has(page)) return undefined;
  return view.preload().then(() => loadedPages.add(page));
}

function preloadWhenIdle(): () => void {
  let idle = 0;
  const pending: WindowPage[] = [...IDLE_PAGES];
  const next = () => {
    const page = pending.shift();
    if (!page) return;
    idle = window.requestIdleCallback(() => {
      void (loadPage(page) ?? Promise.resolve()).catch(() => undefined).finally(next);
    });
  };
  const timer = window.setTimeout(next, IDLE_DELAY_MS);
  return () => {
    pending.length = 0;
    window.clearTimeout(timer);
    window.cancelIdleCallback(idle);
  };
}

export function createShownWindowView(options: {
  page: () => WindowPage;
  serverId: () => string | null;
  agentId: () => string | undefined;
  simpleMode: () => boolean;
  preload: boolean;
}): () => ShownWindowView {
  if (options.preload) onSettled(preloadWhenIdle);
  return createShownView<ShownWindowView>({
    target: () => {
      const page = options.page();
      if (options.simpleMode() && windowPageKind(page) === "settings")
        return { page: "agents", serverId: null, agentId: undefined };
      return { page, serverId: options.serverId(), agentId: options.agentId() };
    },
    same: (left, right) =>
      left.page === right.page && left.serverId === right.serverId && left.agentId === right.agentId,
    area: (from, to) => {
      if (from.page === to.page) return null;
      return windowPageKind(from.page) === "agents" && windowPageKind(to.page) === "agents" ? "chat" : "page";
    },
    prepare: (to) => loadPage(to.page),
  });
}
