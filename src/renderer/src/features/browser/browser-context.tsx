import {
  type BrowserControlState,
  type BrowserDisplayState,
  type BrowserTab,
  LOCAL_SERVER_ID,
} from "@marion/contracts/ipc";
import { createSignal, untrack } from "solid-js";
import { usePlatform } from "../../platform";
import { createScopeGuard } from "../../scope-lifetime";
import { createSimpleContext } from "../../simple-context";
import { useConversationController } from "../conversation/conversation-controller-context";
import { useServerSwitch } from "../servers/server-switch";
import { useServers } from "../servers/servers-context";
import { useWindowPage } from "../window/window-page-context";
import { browserPort } from "./browser-port";
import { activeTabAfterLoad, browserTabsAfterClose } from "./browser-tab-reconciliation";

const BrowserTabs = createSimpleContext({
  name: "Browser tabs",
  init: () => {
    const { landingPreview } = usePlatform();
    const { activeServerId, currentServerSelection } = useServers();
    const browserIsHere = !landingPreview && untrack(activeServerId) === LOCAL_SERVER_ID;
    const { browserVisibilitySuspended: switchHidesBrowser } = useServerSwitch();
    const windowPage = useWindowPage();
    const { browserWindowOpen } = useConversationController();
    const browserVisibilitySuspended = () => switchHidesBrowser() || windowPage.conversationCovered();
    const browserTabsHidden = () => switchHidesBrowser() || (windowPage.conversationCovered() && !browserWindowOpen());
    const scopeIsCurrent = createScopeGuard();

    const [browserTabs, setBrowserTabs] = createSignal<BrowserTab[]>([]);
    const [activeBrowserTabId, setActiveBrowserTabId] = createSignal<string | null>(null);
    const [browserControlState, writeBrowserControlState] = createSignal<BrowserControlState>({ sessions: [] });
    const [noticedBrowserTabIds, setNoticedBrowserTabIds] = createSignal<ReadonlySet<string> | null>(null);
    const browserTabActivationOperations = new Map<string, Promise<void>>();
    let browserChangeRevision = 0;

    function supportsBrowser(): boolean {
      return browserIsHere;
    }

    function loadDisplayState(): Promise<BrowserDisplayState> {
      if (!supportsBrowser()) return Promise.resolve({ tabs: [], activeTabId: null });
      return browserPort().browser.getDisplayState();
    }

    function loadControlState(): Promise<BrowserControlState> {
      if (!supportsBrowser()) return Promise.resolve({ sessions: [] });
      return browserPort().browser.getControlState();
    }

    function beginBrowserLoad(): (state: BrowserDisplayState) => void {
      const requestedAtRevision = browserChangeRevision;
      return (state) => {
        if (!noticedBrowserTabIds()) setNoticedBrowserTabIds(new Set(state.tabs.map((tab) => tab.id)));
        if (browserChangeRevision !== requestedAtRevision) return;
        setBrowserTabs(state.tabs);
        setActiveBrowserTabId(activeTabAfterLoad(state));
      };
    }

    function noticeBrowserTabs(tabIds: readonly string[]): void {
      const noticed = noticedBrowserTabIds();
      if (!noticed || tabIds.every((tabId) => noticed.has(tabId))) return;
      setNoticedBrowserTabIds(new Set([...noticed, ...tabIds]));
    }

    function setBrowserControlState(state: BrowserControlState): void {
      if (supportsBrowser()) writeBrowserControlState(state);
    }

    function applyBrowserChange(tabs: BrowserTab[], activeTabId: string | null): void {
      if (!supportsBrowser()) return;
      browserChangeRevision += 1;
      setBrowserTabs(tabs);
      setActiveBrowserTabId(activeTabId);
    }

    function activateBrowserTab(tabId: string) {
      const operation = browserPort().browser.activate(tabId);
      browserTabActivationOperations.set(tabId, operation);
      void operation
        .catch(() => undefined)
        .finally(() => {
          if (browserTabActivationOperations.get(tabId) === operation) {
            browserTabActivationOperations.delete(tabId);
          }
        });
    }

    async function closeBrowserTab(tabId: string) {
      const selectionIsCurrent = currentServerSelection();
      await browserTabActivationOperations.get(tabId)?.catch(() => undefined);
      if (browserTabsHidden() || !selectionIsCurrent() || !scopeIsCurrent()) {
        return;
      }
      await browserPort().browser.close(tabId);
      if (scopeIsCurrent()) {
        browserChangeRevision += 1;
        const next = browserTabsAfterClose(browserTabs(), tabId, activeBrowserTabId());
        setBrowserTabs(next.tabs);
        setActiveBrowserTabId(next.activeTabId);
      }
    }

    return {
      browserTabs,
      activeBrowserTabId,
      browserVisibilitySuspended,
      browserControlState,
      setBrowserControlState,
      noticedBrowserTabIds,
      noticeBrowserTabs,
      supportsBrowser,
      loadDisplayState,
      loadControlState,
      beginBrowserLoad,
      applyBrowserChange,
      activateBrowserTab,
      closeBrowserTab,
    };
  },
});

export const BrowserTabsProvider = BrowserTabs.provider;
export const useBrowserTabs = BrowserTabs.use;
