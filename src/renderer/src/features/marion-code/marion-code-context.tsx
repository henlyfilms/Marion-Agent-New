import type { MarionCodeStatus } from "@marion/contracts/ipc";
import { createStore, onCleanup, untrack } from "solid-js";
import { usePlatform } from "../../platform";
import { createSimpleContext } from "../../simple-context";
import type { MarionCodeOpenTarget } from "./marion-code-frame";
import { marionCodePort } from "./marion-code-port";

const INITIAL_STATUS: MarionCodeStatus = {
  state: "stopped",
  url: null,
  error: null,
};

const PREWARM_DELAY_MS = 2_500;
const SURFACE_SELECTOR = ".marion-code-surface";

function focusOutsideSurface(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || active.tagName === "IFRAME") return null;
  return active.closest(SURFACE_SELECTOR) ? null : active;
}

function canTakeFocus(element: HTMLElement | null): element is HTMLElement {
  return element?.isConnected === true && !element.closest("[inert]") && element.getClientRects().length > 0;
}

function returnFocusAfterClose(opener: HTMLElement | null): void {
  if (focusOutsideSurface()) return;
  const composer = document.querySelector<HTMLElement>(".app-window [role=textbox][contenteditable=true]");
  const target = [opener, composer].find(canTakeFocus);
  target?.focus({ preventScroll: true });
}

const context = createSimpleContext({
  name: "MarionCodeProvider",
  init: () => {
    const [state, setState] = createStore<{
      open: boolean;
      everOpened: boolean;
      status: MarionCodeStatus;
      pendingTarget: MarionCodeOpenTarget | null;
      targetSeq: number;
    }>({
      open: false,
      everOpened: false,
      status: INITIAL_STATUS,
      pendingTarget: null,
      targetSeq: 0,
    });

    const platform = usePlatform();
    const available =
      platform.chatWindow === null &&
      !platform.landingPreview &&
      document.documentElement.dataset.marionPhone === undefined;
    const port = marionCodePort();
    let disposed = false;
    let opener: HTMLElement | null = null;

    if (available) {
      const unsubscribe = port.onChanged((next) => {
        if (disposed) return;
        setState((draft) => {
          draft.status = next;
        });
      });
      onCleanup(unsubscribe);
      void port
        .getStatus()
        .then((initial) => {
          if (disposed) return;
          setState((draft) => {
            draft.status = initial;
          });
        })
        .catch(() => undefined);
    }

    onCleanup(() => {
      disposed = true;
    });

    if (available) {
      const prewarm = setTimeout(() => {
        if (disposed) return;
        setState((draft) => {
          draft.everOpened = true;
        });
        const current = untrack(() => state.status.state);
        if (current === "stopped") void ensureStarted();
      }, PREWARM_DELAY_MS);
      onCleanup(() => clearTimeout(prewarm));
    }

    async function ensureStarted(): Promise<void> {
      try {
        const next = await port.ensureStarted();
        if (disposed) return;
        setState((draft) => {
          draft.status = next;
        });
      } catch {
        if (disposed) return;
        setState((draft) => {
          draft.status = { state: "error", url: null, error: null };
        });
      }
    }

    function openMarionCode(folder?: string | null, threadId?: string | null): void {
      if (!available) return;
      const workspaceRoot = folder?.trim() || null;
      const normalizedThreadId = threadId?.trim() || null;
      if (!untrack(() => state.open)) opener = focusOutsideSurface();
      setState((draft) => {
        draft.open = true;
        draft.everOpened = true;
        if (workspaceRoot) {
          draft.targetSeq += 1;
          draft.pendingTarget = { seq: draft.targetSeq, workspaceRoot, threadId: normalizedThreadId };
        }
      });
      const current = untrack(() => state.status.state);
      if (current === "stopped" || current === "error") {
        void ensureStarted();
      }
    }

    function closeMarionCode(): void {
      if (!untrack(() => state.open)) return;
      setState((draft) => {
        draft.open = false;
      });
      const returnTo = opener;
      opener = null;
      requestAnimationFrame(() => {
        if (!disposed && !untrack(() => state.open)) returnFocusAfterClose(returnTo);
      });
    }

    function toggleMarionCode(): void {
      if (untrack(() => state.open)) {
        closeMarionCode();
        return;
      }
      openMarionCode();
    }

    async function restartMarionCode(): Promise<void> {
      setState((draft) => {
        draft.status = { state: "starting", url: null, error: null };
      });
      try {
        const next = await port.restart();
        if (disposed) return;
        setState((draft) => {
          draft.status = next;
        });
      } catch {
        if (disposed) return;
        setState((draft) => {
          draft.status = { state: "error", url: null, error: null };
        });
      }
    }

    function pendingTarget(): MarionCodeOpenTarget | null {
      const target = state.pendingTarget;
      return target ? { seq: target.seq, workspaceRoot: target.workspaceRoot, threadId: target.threadId } : null;
    }

    function consumePendingTarget(): MarionCodeOpenTarget | null {
      const target = untrack(pendingTarget);
      if (target !== null) {
        setState((draft) => {
          draft.pendingTarget = null;
        });
      }
      return target;
    }

    return {
      available,
      open: () => state.open,
      everOpened: () => state.everOpened,
      status: () => state.status,
      pendingTarget,
      openMarionCode,
      closeMarionCode,
      toggleMarionCode,
      restartMarionCode,
      consumePendingTarget,
      pickFolder: (initialPath?: string) => port.pickFolder(initialPath ? { initialPath } : undefined),
    };
  },
});

export const MarionCodeProvider = context.provider;
export const useMarionCode = context.use;

export function useOptionalMarionCode() {
  try {
    const marionCode = context.use();
    return marionCode.available ? marionCode : null;
  } catch {
    return null;
  }
}
