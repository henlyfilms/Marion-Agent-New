import type { MarionCodeStatus } from "@marion/contracts/ipc";
import { createStore, onCleanup, untrack } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { marionCodePort } from "./marion-code-port";

const INITIAL_STATUS: MarionCodeStatus = {
  state: "stopped",
  url: null,
  error: null,
};

const context = createSimpleContext({
  name: "MarionCodeProvider",
  init: () => {
    const [state, setState] = createStore<{
      open: boolean;
      everOpened: boolean;
      status: MarionCodeStatus;
      pendingWorkspace: string | null;
      workspaceSeq: number;
    }>({
      open: false,
      everOpened: false,
      status: INITIAL_STATUS,
      pendingWorkspace: null,
      workspaceSeq: 0,
    });

    const port = marionCodePort();
    let disposed = false;

    const unsubscribe = port.onChanged((next) => {
      if (disposed) return;
      setState((draft) => {
        draft.status = next;
      });
    });

    onCleanup(() => {
      disposed = true;
      unsubscribe();
    });

    void port
      .getStatus()
      .then((initial) => {
        if (disposed) return;
        setState((draft) => {
          draft.status = initial;
        });
      })
      .catch(() => undefined);

    async function ensureStarted(): Promise<void> {
      try {
        const next = await port.ensureStarted();
        if (disposed) return;
        setState((draft) => {
          draft.status = next;
        });
      } catch (error) {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        setState((draft) => {
          draft.status = { state: "error", url: null, error: message };
        });
      }
    }

    function openMarionCode(folder?: string | null): void {
      const normalizedFolder = folder?.trim() || null;
      setState((draft) => {
        draft.open = true;
        draft.everOpened = true;
        if (normalizedFolder) {
          draft.pendingWorkspace = normalizedFolder;
          draft.workspaceSeq += 1;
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
      } catch (error) {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        setState((draft) => {
          draft.status = { state: "error", url: null, error: message };
        });
      }
    }

    function consumePendingWorkspace(): string | null {
      const folder = untrack(() => state.pendingWorkspace);
      if (folder !== null) {
        setState((draft) => {
          draft.pendingWorkspace = null;
        });
      }
      return folder;
    }

    return {
      open: () => state.open,
      everOpened: () => state.everOpened,
      status: () => state.status,
      pendingWorkspace: () => state.pendingWorkspace,
      workspaceSeq: () => state.workspaceSeq,
      openMarionCode,
      closeMarionCode,
      toggleMarionCode,
      restartMarionCode,
      consumePendingWorkspace,
      pickFolder: (initialPath?: string) => port.pickFolder(initialPath ? { initialPath } : undefined),
    };
  },
});

export const MarionCodeProvider = context.provider;
export const useMarionCode = context.use;

export function useOptionalMarionCode() {
  try {
    return context.use();
  } catch {
    return null;
  }
}
