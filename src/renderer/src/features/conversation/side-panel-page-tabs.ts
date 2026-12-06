import { createSignal } from "solid-js";

const PAGE_TABS_STORAGE_KEY = "marion:side-panel-page-tabs";

function readPageTabsChoice(): boolean | null {
  try {
    const stored = window.localStorage.getItem(PAGE_TABS_STORAGE_KEY);
    if (stored === "true") return true;
    return stored === "false" ? false : null;
  } catch {
    return null;
  }
}

const [pageTabsChoice, setPageTabsChoice] = createSignal(readPageTabsChoice());

export function pageTabsShown(simpleMode: boolean): boolean {
  return pageTabsChoice() ?? simpleMode;
}

export function showPageTabs(shown: boolean): void {
  setPageTabsChoice(shown);
  try {
    window.localStorage.setItem(PAGE_TABS_STORAGE_KEY, String(shown));
  } catch {}
}
