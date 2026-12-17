import { createContext, createEffect, useContext } from "solid-js";

const PANEL_READY_LIMIT_MS = 300;

export const SettingsTabActiveContext = createContext<() => boolean>(() => true);

export function whileSettingsTabActive(start: () => (() => void) | undefined): void {
  const active = useContext(SettingsTabActiveContext);
  createEffect(active, (isActive) => (isActive ? start() : undefined));
}

export function useSettingsTabActive(): () => boolean {
  return useContext(SettingsTabActiveContext);
}

function panelReady(panel: Element | null): boolean {
  if (!panel || (panel.textContent ?? "").trim().length === 0) return false;
  return panel.querySelector('[aria-busy="true"]') === null;
}

export function revealPanelWhenReady(
  root: HTMLElement,
  selector: string,
  reveal: () => void,
): (() => void) | undefined {
  if (panelReady(root.querySelector(selector))) {
    reveal();
    return undefined;
  }
  const observer = new MutationObserver(() => {
    if (panelReady(root.querySelector(selector))) finish();
  });
  const limit = window.setTimeout(finish, PANEL_READY_LIMIT_MS);
  function stop(): void {
    observer.disconnect();
    window.clearTimeout(limit);
  }
  function finish(): void {
    stop();
    reveal();
  }
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-busy"],
  });
  return stop;
}
